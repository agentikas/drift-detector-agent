/**
 * Example 03: detecting drift in API response shapes from a vendor.
 *
 * Use case: your code consumes a third-party REST API. You define expected
 * response shapes as TypeScript types (or JSON schema). Once a month an
 * agent samples recent live responses and reports if the vendor changed
 * fields without warning.
 *
 * This example also shows wiring the agent to the Anthropic API as a
 * commented-out alternative to the mock — uncomment and set ANTHROPIC_API_KEY
 * to run for real.
 *
 *   npx tsx examples/03-api-response.ts
 */

import { runDriftDetector, type LlmClient, type Tool } from '../src/index.js';

// ─── The spec ───────────────────────────────────────────────────────

const apiSpec = {
  endpoint: 'GET /v2/products/:id',
  responseShape: {
    id: 'string',
    name: 'string',
    price_cents: 'integer',
    currency: 'string',
    in_stock: 'boolean',
  },
};

// ─── Recent live responses (fake) ───────────────────────────────────

const observedResponses = [
  { id: 'p1', name: 'Widget', price: { amount: 1999, currency: 'EUR' }, available: true },
  { id: 'p2', name: 'Gadget', price: { amount: 2999, currency: 'EUR' }, available: false },
  { id: 'p3', name: 'Gizmo', price: { amount: 999, currency: 'USD' }, available: true },
  // The vendor switched price_cents (flat) → price (nested object), and
  // in_stock → available. Classic API breakage.
];

// ─── Tools ──────────────────────────────────────────────────────────

const tools: Tool[] = [
  {
    name: 'list_observed_fields',
    description: 'Top-level keys seen in recent responses with frequency.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const counts: Record<string, number> = {};
      for (const r of observedResponses) {
        for (const k of Object.keys(r)) counts[k] = (counts[k] ?? 0) + 1;
      }
      return counts;
    },
  },
  {
    name: 'inspect_spec_field',
    description: 'What the spec declares for a field.',
    inputSchema: {
      type: 'object',
      properties: { field: { type: 'string' } },
      required: ['field'],
    },
    handler: async (input) => {
      const { field } = input as { field: string };
      const shape = apiSpec.responseShape as Record<string, string>;
      return field in shape
        ? { defined: true, type: shape[field] }
        : { defined: false, allFields: Object.keys(shape) };
    },
  },
  {
    name: 'sample_values',
    description: 'Sample raw values for a top-level field.',
    inputSchema: {
      type: 'object',
      properties: { field: { type: 'string' }, n: { type: 'number' } },
      required: ['field'],
    },
    handler: async (input) => {
      const { field, n = 3 } = input as { field: string; n?: number };
      return observedResponses
        .map((r) => (r as Record<string, unknown>)[field])
        .filter((v) => v !== undefined)
        .slice(0, n);
    },
  },
];

// ─── Option A: mock LLM (default — runs without API key) ───────────

const mockResponses = [
  {
    content: [{ type: 'tool_use' as const, id: '1', name: 'list_observed_fields', input: {} }],
    stopReason: 'tool_use' as const,
    usage: { inputTokens: 300, outputTokens: 50 },
  },
  {
    content: [
      { type: 'tool_use' as const, id: '2', name: 'sample_values', input: { field: 'price', n: 3 } },
    ],
    stopReason: 'tool_use' as const,
    usage: { inputTokens: 350, outputTokens: 60 },
  },
  {
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        driftDetected: true,
        changes: [
          {
            type: 'field_renamed',
            scope: 'GET /v2/products/:id',
            from: 'price_cents',
            to: 'price.amount',
            evidence: 'price_cents (flat int) is gone; instead all 3 responses have a nested price.{amount,currency}',
            confidence: 0.97,
          },
          {
            type: 'field_renamed',
            scope: 'GET /v2/products/:id',
            from: 'in_stock',
            to: 'available',
            evidence: 'in_stock missing in 3/3 responses; available present in 3/3',
            confidence: 0.97,
          },
          {
            type: 'field_removed',
            scope: 'GET /v2/products/:id',
            from: 'currency',
            evidence: 'top-level currency removed (now nested under price)',
            confidence: 0.9,
          },
        ],
        summary: 'Vendor introduced a breaking change: price became a nested object and several fields were renamed',
      }),
    }],
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 500, outputTokens: 300 },
  },
];

let i = 0;
const mockLlm: LlmClient = {
  complete: async () => {
    const r = mockResponses[i++];
    if (!r) throw new Error('mock out of responses');
    return r;
  },
};

// ─── Option B: real Anthropic LLM (uncomment + install @anthropic-ai/sdk) ──
//
// import Anthropic from '@anthropic-ai/sdk';
// const client = new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY });
// const realLlm: LlmClient = {
//   complete: async (req) => {
//     const r = await client.messages.create({
//       model: 'claude-sonnet-4-6',
//       max_tokens: req.maxOutputTokens ?? 4096,
//       system: req.systemPrompt,
//       messages: req.messages.map(toAnthropicMessage),
//       tools: req.tools.map(toAnthropicTool),
//     });
//     return {
//       content: r.content.map(toContentBlock),
//       stopReason: mapStopReason(r.stop_reason),
//       usage: { inputTokens: r.usage.input_tokens, outputTokens: r.usage.output_tokens },
//     };
//   },
// };

const verdict = await runDriftDetector({
  llm: mockLlm, // swap to realLlm when you're ready
  spec: apiSpec,
  specName: apiSpec.endpoint,
  tools,
  onEvent: (e) => {
    if (e.type === 'tool.call') console.log(`→ ${e.tool}`);
    if (e.type === 'cap.hit') console.log(`⚠ cap hit: ${e.cap}`);
  },
});

console.log('\n────────────────────────────');
console.log(`Drift detected: ${verdict.driftDetected}`);
console.log(`Changes: ${verdict.changes.length}`);
for (const c of verdict.changes) {
  console.log(`  [${c.confidence.toFixed(2)}] ${c.type}: ${c.from ?? '∅'} → ${c.to ?? '∅'} (${c.scope})`);
}
console.log(`\nMeta: ${verdict.meta.iterationsUsed} iter, ${verdict.meta.tokensInput + verdict.meta.tokensOutput} tokens, ${verdict.meta.durationMs}ms, stopped: ${verdict.meta.stopReason}`);
