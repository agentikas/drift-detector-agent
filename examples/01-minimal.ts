/**
 * Example 01: minimal end-to-end run with a mock LLM.
 *
 * This example does NOT call any real model — it scripts a fake LLM that
 * walks through tool calls and emits a verdict. Run it to see the loop
 * mechanics, telemetry events, and verdict shape without an API key.
 *
 *   npx tsx examples/01-minimal.ts
 */

import { runDriftDetector, type AgentEvent, type LlmClient, type Tool } from '../src/index.js';

// 1) The spec we want to keep in sync with reality.
const spec = {
  scope: 'users',
  fields: ['id', 'first_name', 'last_name', 'email'],
};

// 2) Some real-world observations our system has captured (e.g. recent API
// payloads, parsed CSVs, log entries — whatever).
const observations = [
  { id: 1, firstName: 'Alice', lastName: 'A', email: 'a@x.com' },
  { id: 2, firstName: 'Bob', lastName: 'B', email: 'b@x.com' },
  { id: 3, firstName: 'Carol', lastName: 'C', email: 'c@x.com' },
];

// 3) Tools the agent can call. These are the only domain-specific code.
const tools: Tool[] = [
  {
    name: 'list_observed_fields',
    description: 'Lists fields seen in real-world observations.',
    inputSchema: { type: 'object', properties: { scope: { type: 'string' } } },
    handler: async () => Object.keys(observations[0] ?? {}),
  },
  {
    name: 'inspect_spec_field',
    description: 'Look up what the spec says about a field.',
    inputSchema: {
      type: 'object',
      properties: { scope: { type: 'string' }, field: { type: 'string' } },
    },
    handler: async (input) => {
      const { field } = input as { field: string };
      return { defined: spec.fields.includes(field), spec_fields: spec.fields };
    },
  },
];

// 4) A scripted mock LLM that simulates the reasoning the real model would do.
const scriptedResponses = [
  // First turn: the model lists observed fields
  {
    content: [{ type: 'tool_use' as const, id: 'tu_1', name: 'list_observed_fields', input: { scope: 'users' } }],
    stopReason: 'tool_use' as const,
    usage: { inputTokens: 200, outputTokens: 50 },
  },
  // Second turn: it inspects the spec to compare
  {
    content: [{ type: 'tool_use' as const, id: 'tu_2', name: 'inspect_spec_field', input: { scope: 'users', field: 'firstName' } }],
    stopReason: 'tool_use' as const,
    usage: { inputTokens: 250, outputTokens: 60 },
  },
  // Third turn: emit the verdict
  {
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        driftDetected: true,
        changes: [
          {
            type: 'field_renamed',
            scope: 'users',
            from: 'first_name',
            to: 'firstName',
            evidence: '3/3 observations use firstName; spec still says first_name',
            confidence: 0.95,
          },
          {
            type: 'field_renamed',
            scope: 'users',
            from: 'last_name',
            to: 'lastName',
            evidence: '3/3 observations use lastName; spec still says last_name',
            confidence: 0.95,
          },
        ],
        summary: 'Two fields appear to have been renamed to camelCase',
      }),
    }],
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 300, outputTokens: 200 },
  },
];

let i = 0;
const llm: LlmClient = {
  complete: async () => {
    const r = scriptedResponses[i++];
    if (!r) throw new Error('mock out of responses');
    return r;
  },
};

// 5) Run the agent and print events as they happen.
const events: AgentEvent[] = [];
const verdict = await runDriftDetector({
  llm,
  spec,
  specName: 'users (mock)',
  tools,
  onEvent: (e) => {
    events.push(e);
    console.log(`[${e.type}]`, JSON.stringify(e).slice(0, 120));
  },
});

console.log('\n────────────────────────────');
console.log('VERDICT:');
console.log(JSON.stringify(verdict, null, 2));
console.log(`\n${events.length} events emitted, ${verdict.meta.iterationsUsed} iterations, ${verdict.meta.tokensInput + verdict.meta.tokensOutput} total tokens.`);
