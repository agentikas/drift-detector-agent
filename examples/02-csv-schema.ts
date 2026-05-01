/**
 * Example 02: detecting drift in CSV column schemas from a third-party feed.
 *
 * Use case: you import a CSV from a partner every day. You have a code-defined
 * schema describing the expected columns. Once a month you want an agent to
 * check whether the partner has silently changed column names or formats.
 *
 * This example uses a mock LLM (no API key needed) but the structure is
 * exactly what you would deploy with Anthropic / OpenAI / etc.
 *
 *   npx tsx examples/02-csv-schema.ts
 */

import { runDriftDetector, type LlmClient, type Tool } from '../src/index.js';

// ─── The spec ────────────────────────────────────────────────────────

const csvSchema = {
  feed: 'partner_orders_daily',
  columns: [
    { name: 'order_id', type: 'string' },
    { name: 'customer_email', type: 'string' },
    { name: 'placed_at', type: 'date', format: 'YYYY-MM-DD' },
    { name: 'total_eur', type: 'number' },
    { name: 'status', type: 'enum', values: ['pending', 'shipped', 'delivered'] },
  ],
};

// ─── Observed CSVs from the last 30 days ────────────────────────────

const observedRows = [
  // Day 1-25: matches spec
  ...Array.from({ length: 25 }, (_, i) => ({
    order_id: `O-${i}`,
    customer_email: `c${i}@x.com`,
    placed_at: '2026-04-15',
    total_eur: 99.5,
    status: 'shipped',
  })),
  // Day 26-30: partner started using ISO timestamp instead of date
  ...Array.from({ length: 5 }, (_, i) => ({
    order_id: `O-${100 + i}`,
    customer_email: `c${100 + i}@x.com`,
    placed_at: '2026-04-30T14:23:00Z',
    total_eur: 99.5,
    status: 'shipped',
  })),
];

// ─── Tools ──────────────────────────────────────────────────────────

const tools: Tool[] = [
  {
    name: 'list_observed_fields',
    description: 'Returns observed column names with frequency.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => {
      const counts: Record<string, number> = {};
      for (const row of observedRows) {
        for (const k of Object.keys(row)) counts[k] = (counts[k] ?? 0) + 1;
      }
      return Object.entries(counts).map(([name, count]) => ({ name, count, total: observedRows.length }));
    },
  },
  {
    name: 'inspect_spec_field',
    description: 'What the spec says about a column.',
    inputSchema: {
      type: 'object',
      properties: { field: { type: 'string' } },
      required: ['field'],
    },
    handler: async (input) => {
      const { field } = input as { field: string };
      return csvSchema.columns.find((c) => c.name === field) ?? { defined: false };
    },
  },
  {
    name: 'sample_values',
    description: 'Returns up to N raw values seen for a column.',
    inputSchema: {
      type: 'object',
      properties: { field: { type: 'string' }, n: { type: 'number' } },
      required: ['field'],
    },
    handler: async (input) => {
      const { field, n = 5 } = input as { field: string; n?: number };
      const values: unknown[] = [];
      for (const row of observedRows) {
        if (field in row) values.push((row as Record<string, unknown>)[field]);
        if (values.length >= n) break;
      }
      return values;
    },
  },
];

// ─── Mock LLM (stand-in for Anthropic / OpenAI) ────────────────────

const responses = [
  {
    content: [{ type: 'tool_use' as const, id: '1', name: 'list_observed_fields', input: {} }],
    stopReason: 'tool_use' as const,
    usage: { inputTokens: 300, outputTokens: 50 },
  },
  {
    content: [{ type: 'tool_use' as const, id: '2', name: 'sample_values', input: { field: 'placed_at', n: 8 } }],
    stopReason: 'tool_use' as const,
    usage: { inputTokens: 350, outputTokens: 60 },
  },
  {
    content: [{ type: 'tool_use' as const, id: '3', name: 'inspect_spec_field', input: { field: 'placed_at' } }],
    stopReason: 'tool_use' as const,
    usage: { inputTokens: 400, outputTokens: 60 },
  },
  {
    content: [{
      type: 'text' as const,
      text: JSON.stringify({
        driftDetected: true,
        changes: [{
          type: 'format_changed',
          scope: 'partner_orders_daily',
          from: 'YYYY-MM-DD (date)',
          to: 'ISO 8601 timestamp',
          evidence: '5/30 rows use full ISO timestamps; the rest still date-only. Looks like a recent format change.',
          confidence: 0.85,
        }],
        summary: 'The placed_at column appears to be transitioning to ISO 8601 timestamps',
      }),
    }],
    stopReason: 'end_turn' as const,
    usage: { inputTokens: 500, outputTokens: 250 },
  },
];

let i = 0;
const llm: LlmClient = {
  complete: async () => {
    const r = responses[i++];
    if (!r) throw new Error('mock out of responses');
    return r;
  },
};

const verdict = await runDriftDetector({
  llm,
  spec: csvSchema,
  specName: 'partner_orders_daily.csv',
  tools,
  onEvent: (e) => {
    if (e.type === 'tool.call') console.log(`→ ${e.tool}(${JSON.stringify(e.args)})`);
  },
});

console.log('\n────────────────────────────');
console.log(`Drift detected: ${verdict.driftDetected}`);
console.log(`Confidence range: ${Math.min(...verdict.changes.map((c) => c.confidence))} – ${Math.max(...verdict.changes.map((c) => c.confidence))}`);
for (const change of verdict.changes) {
  console.log(`  • [${change.type}] ${change.scope}: ${change.from ?? ''} → ${change.to ?? ''}`);
  console.log(`    ${change.evidence}`);
}
console.log(`\nSummary: ${verdict.summary}`);
