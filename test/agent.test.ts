/**
 * Tests for the agent loop using a deterministic mock LLM.
 *
 * The mock is scripted: each call you push a response onto a queue, the
 * mock pops one and returns it. This lets us assert exact loop behavior
 * (tool dispatch, cap-hit, graceful degradation) without real LLM calls.
 */

import { describe, expect, it, vi } from 'vitest';
import { runDriftDetector } from '../src/agent.js';
import type { LlmClient, LlmResponse } from '../src/llm-client.js';
import type { Tool } from '../src/tools.js';
import type { AgentEvent } from '../src/types.js';

function scriptedLlm(responses: LlmResponse[]): {
  llm: LlmClient;
  callCount: () => number;
} {
  let i = 0;
  return {
    llm: {
      complete: vi.fn(async () => {
        const r = responses[i++];
        if (!r) throw new Error(`scripted LLM out of responses at call ${i}`);
        return r;
      }) as LlmClient['complete'],
    },
    callCount: () => i,
  };
}

function textResponse(text: string, tokens = { input: 100, output: 50 }): LlmResponse {
  return {
    content: [{ type: 'text', text }],
    stopReason: 'end_turn',
    usage: { inputTokens: tokens.input, outputTokens: tokens.output },
  };
}

function toolCallResponse(name: string, input: unknown, id = 'tu_1'): LlmResponse {
  return {
    content: [{ type: 'tool_use', id, name, input }],
    stopReason: 'tool_use',
    usage: { inputTokens: 100, outputTokens: 50 },
  };
}

const trivialTool: Tool = {
  name: 'list_observed_fields',
  description: 'List observed fields',
  inputSchema: { type: 'object', properties: { scope: { type: 'string' } } },
  handler: async () => ['id', 'firstName', 'last_name'],
};

describe('runDriftDetector', () => {
  it('returns the verdict from a single end_turn response', async () => {
    const { llm, callCount } = scriptedLlm([
      textResponse(`{"driftDetected":false,"changes":[],"summary":"clean"}`),
    ]);

    const verdict = await runDriftDetector({
      llm,
      spec: {},
      specName: 'test_spec',
      tools: [trivialTool],
    });

    expect(verdict.driftDetected).toBe(false);
    expect(verdict.summary).toBe('clean');
    expect(verdict.meta.stopReason).toBe('end_turn');
    expect(verdict.meta.iterationsUsed).toBe(1);
    expect(callCount()).toBe(1);
  });

  it('dispatches tool calls and feeds results back', async () => {
    const { llm } = scriptedLlm([
      toolCallResponse('list_observed_fields', { scope: 'users' }),
      textResponse(`{"driftDetected":true,"changes":[{"type":"field_added","scope":"users","to":"firstName","evidence":"saw it","confidence":0.9}],"summary":"new field"}`),
    ]);

    const verdict = await runDriftDetector({
      llm,
      spec: {},
      specName: 'test_spec',
      tools: [trivialTool],
    });

    expect(verdict.driftDetected).toBe(true);
    expect(verdict.changes).toHaveLength(1);
    expect(verdict.meta.iterationsUsed).toBe(2);
  });

  it('hits maxIterations cap and asks for verdict in final turn', async () => {
    // 2 tool-use rounds + 1 final no-tools turn = 3 iterations matches cap
    const { llm } = scriptedLlm([
      toolCallResponse('list_observed_fields', { scope: 'a' }, 'tu_1'),
      toolCallResponse('list_observed_fields', { scope: 'b' }, 'tu_2'),
      textResponse(`{"driftDetected":false,"changes":[],"summary":"out of budget"}`),
    ]);

    const events: AgentEvent[] = [];
    const verdict = await runDriftDetector({
      llm,
      spec: {},
      specName: 'test_spec',
      tools: [trivialTool],
      caps: { maxIterations: 3, maxTokens: 1_000_000 },
      onEvent: (e) => events.push(e),
    });

    expect(verdict.meta.stopReason).toBe('max_iterations');
    expect(events.some((e) => e.type === 'cap.hit' && e.cap === 'iterations')).toBe(true);
    expect(verdict.summary).toContain('out of budget');
  });

  it('hits maxTokens cap and degrades gracefully', async () => {
    const { llm } = scriptedLlm([
      toolCallResponse('list_observed_fields', { scope: 'a' }, 'tu_1'),
      // After this response, tokens used will exceed cap
      textResponse(
        `{"driftDetected":false,"changes":[],"summary":"forced verdict"}`,
        { input: 500, output: 500 },
      ),
    ]);

    const verdict = await runDriftDetector({
      llm,
      spec: {},
      specName: 'test_spec',
      tools: [trivialTool],
      caps: { maxIterations: 99, maxTokens: 200 },
    });

    expect(['max_tokens', 'end_turn']).toContain(verdict.meta.stopReason);
  });

  it('returns error verdict if LLM throws', async () => {
    const llm: LlmClient = {
      complete: vi.fn(async () => {
        throw new Error('rate limited');
      }) as LlmClient['complete'],
    };

    const verdict = await runDriftDetector({
      llm,
      spec: {},
      specName: 'test_spec',
      tools: [trivialTool],
    });

    expect(verdict.meta.stopReason).toBe('error');
    expect(verdict.driftDetected).toBe(false);
  });

  it('emits expected event types in order', async () => {
    const { llm } = scriptedLlm([
      toolCallResponse('list_observed_fields', { scope: 'x' }),
      textResponse(`{"driftDetected":false,"changes":[],"summary":"ok"}`),
    ]);

    const events: AgentEvent[] = [];
    await runDriftDetector({
      llm,
      spec: {},
      specName: 'test_spec',
      tools: [trivialTool],
      onEvent: (e) => events.push(e),
    });

    const types = events.map((e) => e.type);
    expect(types[0]).toBe('agent.start');
    expect(types).toContain('iteration.start');
    expect(types).toContain('tool.call');
    expect(types).toContain('tool.result');
    expect(types[types.length - 1]).toBe('agent.end');
  });

  it('handles unknown tool gracefully', async () => {
    const { llm } = scriptedLlm([
      toolCallResponse('nonexistent_tool', {}),
      textResponse(`{"driftDetected":false,"changes":[],"summary":"recovered"}`),
    ]);

    const verdict = await runDriftDetector({
      llm,
      spec: {},
      specName: 'test_spec',
      tools: [trivialTool],
    });

    expect(verdict.summary).toBe('recovered');
  });
});
