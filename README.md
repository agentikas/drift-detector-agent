# drift-detector-agent

> An agentic pattern for keeping a code-as-spec in sync with the real world.

[![CI](https://github.com/agentikas/drift-detector-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/agentikas/drift-detector-agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](./LICENSE)
[![Open source by Agentikas](https://img.shields.io/badge/open--source-by%20Agentikas-2b6cb0)](https://github.com/agentikas)

When you maintain a contract in code — an API client's response types, a CSV
import schema, an Excel template definition, a database migration target —
the contract eventually drifts from what your system actually receives.
External vendors rename fields. Partners change date formats. Upstream
systems silently add columns.

`drift-detector-agent` is a small, model-agnostic agent loop that **reasons
over the data your system has actually observed** (not over external
documentation, which is often missing or stale) and emits a structured
verdict about whether your spec is drifting.

You decide what to do with the verdict — open a PR, page someone, post to
Slack, ignore it. The agent just answers the question.

```
┌─────────────────────────────────────────────────────────────┐
│                                                             │
│   ┌──────────┐                                              │
│   │   Spec   │ ─────┐                                       │
│   │ (code)   │      │                                       │
│   └──────────┘      │      ┌─────────┐    ┌─────────────┐   │
│                     ├────► │  Agent  │ ──►│   Verdict   │   │
│   ┌──────────┐      │      │  loop   │    │  (drift?    │   │
│   │ Observed │ ─────┘      │  + LLM  │    │  changes?   │   │
│   │   data   │             └─────────┘    │  evidence?) │   │
│   │ (real)   │                  │         └─────────────┘   │
│   └──────────┘                  │                           │
│                          tools the agent calls              │
│                          to inspect both sides              │
│                                                             │
└─────────────────────────────────────────────────────────────┘
```

## Why this exists

Most "schema drift" tooling either (a) does lexical diffs, which produce
endless false positives on cosmetic renames, or (b) tries to scrape vendor
documentation, which is usually unavailable for closed enterprise systems.

This package takes a different stance: **your production data is the most
honest source of truth about what the contract actually looks like today.**
An LLM can semantically reason over real samples — distinguishing a
camelCase rename from a typo, a format migration from one weird payload —
in a way pure lexical comparison cannot.

The cost is one LLM run per check. With reasonable caps, that's ~$0.20–0.50
per run with current models. Cheap enough to run monthly per spec; too
expensive to run on every API response.

## Install

```bash
npm install drift-detector-agent
```

The package has zero LLM-provider dependencies. You bring your own client
implementing the small `LlmClient` interface — works with Anthropic, OpenAI,
local Ollama models, or anything else.

## Quickstart

```typescript
import { runDriftDetector, type LlmClient, type Tool } from 'drift-detector-agent';

// 1. Your code-as-spec.
const spec = { fields: ['id', 'first_name', 'last_name'] };

// 2. Tools the agent uses to inspect the spec and the observations.
//    These are the only domain-specific code you write.
const tools: Tool[] = [
  {
    name: 'list_observed_fields',
    description: 'Lists fields seen in real production data.',
    inputSchema: { type: 'object', properties: {} },
    handler: async () => ['id', 'firstName', 'lastName'], // from your DB / logs / R2 / wherever
  },
  // ... more tools (see examples/)
];

// 3. An LLM client. See examples/03-api-response.ts for a real Anthropic adapter.
const llm: LlmClient = /* your provider here */;

// 4. Run.
const verdict = await runDriftDetector({
  llm,
  spec,
  specName: 'users.json',
  tools,
});

if (verdict.driftDetected) {
  console.log(`Drift! ${verdict.summary}`);
  // → open a PR, page on-call, post to Slack, etc.
}
```

## Concepts

### The verdict

```typescript
type Verdict = {
  driftDetected: boolean;
  changes: Array<{
    type: 'field_renamed' | 'field_added' | 'field_removed' |
          'type_changed' | 'format_changed' | 'cardinality_changed' | string;
    scope: string;       // which part of the spec is affected
    from?: string;
    to?: string;
    evidence: string;    // free-text justification — useful in PR descriptions
    confidence: number;  // 0..1
  }>;
  summary: string;
  meta: {
    iterationsUsed: number;
    tokensInput: number;
    tokensOutput: number;
    stopReason: 'end_turn' | 'max_iterations' | 'max_tokens' | 'error';
    durationMs: number;
  };
};
```

The runtime caller decides what counts as "actionable drift". A common rule:
act on changes with `confidence >= 0.8`, log the rest.

### Caps

The agent loop is bounded by **two caps in parallel**:

```typescript
{
  maxIterations: 8,    // hard cap on tool-use rounds
  maxTokens: 60_000,   // safety net for runaway context growth
}
```

They protect against different failure modes:

- `maxIterations` catches indecisive agents that never stop calling tools
- `maxTokens` catches a single huge tool result blowing up the context

When a cap is hit the agent does **not** abort — it gets one final
tool-less iteration with a system message asking it to emit a verdict with
whatever evidence it has, marked low-confidence. This converts cap-hit into
graceful degradation.

You can override the defaults:

```typescript
runDriftDetector({
  // ...
  caps: { maxIterations: 12, maxTokens: 100_000 },
});
```

### Telemetry

Every interesting moment in the loop produces an event. Hook it into
whatever sink you use:

```typescript
runDriftDetector({
  // ...
  onEvent: (e) => {
    // e.type: 'agent.start' | 'iteration.start' | 'tool.call' | ...
    metrics.record(e);
  },
});
```

Events include: `agent.start`, `agent.end`, `iteration.start`,
`iteration.end`, `tool.call`, `tool.result`, `cap.hit`, `error`.

### The recommended tools

The bundled system prompt assumes four tool names. You can keep them, replace
them, or override the prompt entirely.

| Tool | What it returns |
|---|---|
| `list_observed_fields(scope)` | Field/column/key names seen in observations, optionally with frequency |
| `inspect_spec_field(scope, field)` | What the spec currently says about a field |
| `sample_values(scope, field, n)` | Up to `n` raw observed values |
| `diff_against_spec(scope)` | Lexical diff (assistance for the agent, not its decision) |

If your domain doesn't fit this shape, supply your own `systemPrompt`.

## Examples

```bash
npm run example:minimal   # 30-line end-to-end with mock LLM
npm run example:csv       # CSV column drift from a partner feed
npm run example:api       # API response shape drift from a vendor
```

All examples run without any API key (using a scripted mock LLM). The third
example also includes a commented-out adapter for the Anthropic SDK as a
template for production wiring.

## When NOT to use this

- **For real-time validation.** This is for periodic audits (e.g. monthly
  cron), not for every payload. If you need real-time validation, use a JSON
  schema validator in the request path.
- **When you have actual specs from the source.** If your vendor publishes
  an OpenAPI changelog, follow that — don't pay an LLM to guess.
- **For high-stakes automatic remediation.** The agent's verdict should
  always go through human review before code changes.

## Design principles

1. **Provider-agnostic.** Zero hard dependencies on any LLM SDK. Bring your
   own `LlmClient`.
2. **Caps are non-optional.** Loops without budgets are an outage waiting to
   happen.
3. **Graceful degradation over abort.** A cap-hit produces a low-confidence
   verdict, not an exception.
4. **Explicit telemetry.** Every iteration is observable. The runtime
   doesn't decide where to store it — that's your call.
5. **Domain logic stays out.** The package never assumes what your spec or
   observations look like. You wire it via tools.

## Maintained by Agentikas

`drift-detector-agent` is part of [Agentikas](https://github.com/agentikas)'
open-source initiative: extracting reusable agentic patterns from the
infrastructure we build for our own products and shipping them as small,
focused packages anyone can use.

We open-source the **patterns**, not the products. Each package in the
initiative shares three properties:

1. **Domain-agnostic.** Nothing in the code knows what we use it for. The
   examples are deliberately neutral.
2. **Provider-agnostic.** Bring your own LLM, your own database, your own
   deployment target.
3. **Production-shaped.** Caps, telemetry hooks, graceful degradation,
   tests — the things you actually need to run something at 3am.

If a pattern would benefit you, take it. If you improve it, send the
improvement back. That's the whole protocol.

## Contributing

PRs welcome — especially:

- LLM client adapters (OpenAI, Gemini, Ollama, etc.) as separate packages or
  example wrappers
- Additional `examples/` for new domains (database schemas, GraphQL, etc.)
- Improvements to the verdict parser tolerance

Please add tests for any behavior change.

## License

MIT
