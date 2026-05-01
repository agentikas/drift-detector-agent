/**
 * Public types for drift-detector-agent.
 *
 * The agent's job is to compare a code-as-spec with real-world observations
 * (data your system actually receives) and emit a structured verdict about
 * whether the spec is drifting from reality.
 */

/**
 * Anything you can describe as a contract: a JSON schema, a CSV column list,
 * an API response shape, an Excel sheet definition. The agent doesn't care
 * about the structure — it inspects the spec via tools you provide.
 */
export type Spec = Record<string, unknown>;

/**
 * One real-world data sample your system has observed. Could be a parsed
 * CSV row, an HTTP response body, an xlsx sheet, anything.
 */
export type Observation = Record<string, unknown>;

/** Categories of drift the agent can report. Extensible at runtime — the
 * agent may emit string types not in this list; treat them as opaque. */
export type DriftType =
  | 'field_renamed'
  | 'field_added'
  | 'field_removed'
  | 'type_changed'
  | 'format_changed'
  | 'cardinality_changed'
  | 'other';

export type DriftChange = {
  type: DriftType | string;
  /** What part of the spec is affected (e.g. sheet name, endpoint, table). */
  scope: string;
  /** Old value or position in the spec, if applicable. */
  from?: string;
  /** New value or position observed, if applicable. */
  to?: string;
  /** Free-text justification the agent provides. Useful in PR descriptions. */
  evidence: string;
  /** 0..1. Higher = more confident this is real drift, not noise. */
  confidence: number;
};

export type Verdict = {
  driftDetected: boolean;
  changes: DriftChange[];
  summary: string;
  /** Telemetry the runtime fills in. */
  meta: VerdictMeta;
};

export type VerdictMeta = {
  iterationsUsed: number;
  tokensInput: number;
  tokensOutput: number;
  stopReason: 'end_turn' | 'max_iterations' | 'max_tokens' | 'error';
  durationMs: number;
};

/** A telemetry event emitted during the agent's run. The runtime calls your
 * `onEvent` callback for each — store them wherever you like (Postgres,
 * Cloudflare Analytics Engine, OpenTelemetry, stdout). */
export type AgentEvent =
  | { type: 'agent.start'; ts: number; spec: string }
  | { type: 'agent.end'; ts: number; verdict: Verdict }
  | { type: 'iteration.start'; ts: number; n: number }
  | { type: 'iteration.end'; ts: number; n: number; tokensIn: number; tokensOut: number }
  | { type: 'tool.call'; ts: number; tool: string; args: unknown }
  | { type: 'tool.result'; ts: number; tool: string; durationMs: number; resultSize: number }
  | { type: 'cap.hit'; ts: number; cap: 'iterations' | 'tokens'; value: number }
  | { type: 'error'; ts: number; message: string };
