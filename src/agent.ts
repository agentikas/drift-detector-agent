/**
 * The agent loop.
 *
 * Given an LLM client, a spec, and a set of tools, the agent reasons about
 * whether the spec drifts from real-world observations and emits a Verdict.
 *
 * The loop is bounded by `caps`. When a cap is hit the agent gets one final
 * tool-less turn to emit its verdict with whatever evidence it has — this
 * is graceful degradation, not error.
 */

import { DEFAULT_CAPS, isCapped, type Caps } from './caps.js';
import type { LlmClient, LlmContentBlock, LlmMessage, LlmTool } from './llm-client.js';
import type { Tool } from './tools.js';
import type { AgentEvent, Spec, Verdict, VerdictMeta } from './types.js';
import { parseVerdict } from './verdict.js';

export type RunDriftDetectorArgs = {
  llm: LlmClient;
  /** A description of the spec passed to the model. The agent doesn't access
   * the spec directly — it inspects it via your `inspect_spec_field` tool. */
  spec: Spec;
  /** Human-readable spec name (e.g. "sage_despachos.xlsx"). Shown to the model
   * in the system prompt and emitted as `agent.start.spec`. */
  specName: string;
  /** The tools the agent may call. Conventionally: list_observed_fields,
   * inspect_spec_field, sample_values, diff_against_spec — but any names work
   * if you supply your own systemPrompt. */
  tools: Tool[];
  caps?: Caps;
  /** Override the default system prompt. Use the bundled one if you stick
   * to the recommended tool names. */
  systemPrompt?: string;
  /** Telemetry hook. Called for every interesting moment; route to whatever
   * sink (Postgres, OTel, stdout). */
  onEvent?: (event: AgentEvent) => void;
  /** Override the recommended `maxOutputTokens` per LLM call. Default 4096. */
  maxOutputTokensPerCall?: number;
};

export const DEFAULT_SYSTEM_PROMPT = `You are a drift detector. Your job is to compare a code-defined specification with real-world observations and decide whether the spec is drifting from reality.

You have tools to:
- list_observed_fields(scope): list fields/columns/keys actually seen in observations
- inspect_spec_field(scope, field): see what the spec currently says
- sample_values(scope, field, n): see real values for a field
- diff_against_spec(scope): get a raw lexical diff (assistance, not decision)

Use them iteratively. Reason semantically, not lexically: a renamed field with similar values is drift; a typo in one observation out of fifty is noise. Compute confidence honestly:
- 1.0 = spec is clearly broken, every observation contradicts it
- 0.8 = strong signal across most observations, very likely drift
- 0.5 = ambiguous, could be drift or noise
- 0.2 = probably noise

Stop as soon as you have enough evidence — don't fish for more data than you need.

Emit your final answer as a single JSON object inside a text response:

{
  "driftDetected": boolean,
  "changes": [
    {
      "type": "field_renamed | field_added | field_removed | type_changed | format_changed | cardinality_changed | other",
      "scope": "string (which part of the spec is affected)",
      "from": "string (old value, if applicable)",
      "to": "string (new value, if applicable)",
      "evidence": "string (your reasoning, citing how many observations support this)",
      "confidence": 0..1
    }
  ],
  "summary": "string (one-sentence explanation of what's happening)"
}

Do not wrap the JSON in code fences. Do not write anything after the JSON.`;

const CAP_HIT_INSTRUCTION = `You have used your tool budget. Emit your final verdict JSON now with the evidence you have gathered so far. If your confidence is below 0.5 for any change, mark driftDetected=false and explain in summary that you ran out of budget before reaching certainty. Do NOT call any more tools.`;

export async function runDriftDetector(args: RunDriftDetectorArgs): Promise<Verdict> {
  const caps = args.caps ?? DEFAULT_CAPS;
  const systemPrompt = args.systemPrompt ?? DEFAULT_SYSTEM_PROMPT;
  const maxOutputTokens = args.maxOutputTokensPerCall ?? 4096;
  const startedAt = Date.now();

  args.onEvent?.({ type: 'agent.start', ts: startedAt, spec: args.specName });

  const toolDefs: LlmTool[] = args.tools.map((t) => ({
    name: t.name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
  const toolByName = new Map(args.tools.map((t) => [t.name, t]));

  const messages: LlmMessage[] = [
    {
      role: 'user',
      content: `Spec under review: ${args.specName}\n\nUse the tools to inspect both the spec and the real-world observations, then emit your verdict.`,
    },
  ];

  let iterations = 0;
  let tokensIn = 0;
  let tokensOut = 0;
  let stopReason: VerdictMeta['stopReason'] = 'end_turn';
  let lastTextResponse = '';

  while (iterations < caps.maxIterations) {
    iterations++;
    args.onEvent?.({ type: 'iteration.start', ts: Date.now(), n: iterations });

    // The N-th iteration (where N == maxIterations) is the "final capped
    // turn": tools are removed and the model is asked to emit a verdict.
    const tokensUsed = tokensIn + tokensOut;
    const isFinalCappedTurn =
      iterations >= caps.maxIterations || tokensUsed >= caps.maxTokens;

    if (isFinalCappedTurn) {
      const which: 'iterations' | 'tokens' =
        iterations >= caps.maxIterations ? 'iterations' : 'tokens';
      args.onEvent?.({
        type: 'cap.hit',
        ts: Date.now(),
        cap: which,
        value: which === 'iterations' ? iterations : tokensUsed,
      });
      stopReason = which === 'iterations' ? 'max_iterations' : 'max_tokens';
      messages.push({ role: 'user', content: CAP_HIT_INSTRUCTION });
    }

    let response;
    try {
      response = await args.llm.complete({
        systemPrompt,
        messages,
        tools: isFinalCappedTurn ? [] : toolDefs,
        maxOutputTokens,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      args.onEvent?.({ type: 'error', ts: Date.now(), message });
      stopReason = 'error';
      break;
    }

    tokensIn += response.usage.inputTokens;
    tokensOut += response.usage.outputTokens;
    args.onEvent?.({
      type: 'iteration.end',
      ts: Date.now(),
      n: iterations,
      tokensIn: response.usage.inputTokens,
      tokensOut: response.usage.outputTokens,
    });

    messages.push({ role: 'assistant', content: response.content });
    lastTextResponse = textOf(response.content);

    if (isFinalCappedTurn || response.stopReason === 'end_turn') {
      // Final answer emitted — exit loop.
      break;
    }

    // Otherwise dispatch any tool calls.
    const toolCalls = response.content.filter((b) => b.type === 'tool_use');
    if (toolCalls.length === 0) {
      // Model stopped without calling tools and without end_turn. Treat as done.
      break;
    }

    for (const block of toolCalls) {
      if (block.type !== 'tool_use') continue;
      const tool = toolByName.get(block.name);
      const callTs = Date.now();
      args.onEvent?.({ type: 'tool.call', ts: callTs, tool: block.name, args: block.input });

      let resultStr: string;
      let isError = false;
      if (!tool) {
        resultStr = JSON.stringify({ error: `Unknown tool: ${block.name}` });
        isError = true;
      } else {
        try {
          const result = await tool.handler(block.input);
          resultStr = JSON.stringify(result ?? null);
        } catch (err) {
          resultStr = JSON.stringify({
            error: err instanceof Error ? err.message : String(err),
          });
          isError = true;
        }
      }

      args.onEvent?.({
        type: 'tool.result',
        ts: Date.now(),
        tool: block.name,
        durationMs: Date.now() - callTs,
        resultSize: resultStr.length,
      });

      messages.push({
        role: 'tool_result',
        toolUseId: block.id,
        content: resultStr,
        ...(isError ? { isError } : {}),
      });
    }
  }

  const meta: VerdictMeta = {
    iterationsUsed: iterations,
    tokensInput: tokensIn,
    tokensOutput: tokensOut,
    stopReason,
    durationMs: Date.now() - startedAt,
  };

  const verdict = stopReason === 'error'
    ? { driftDetected: false, changes: [], summary: 'Agent failed before reaching a verdict.', meta }
    : parseVerdict(lastTextResponse, meta);

  args.onEvent?.({ type: 'agent.end', ts: Date.now(), verdict });
  return verdict;
}

function textOf(content: LlmContentBlock[]): string {
  return content
    .filter((b): b is { type: 'text'; text: string } => b.type === 'text')
    .map((b) => b.text)
    .join('\n');
}
