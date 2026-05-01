/**
 * Tool interface the agent uses to inspect the spec and observations.
 *
 * You implement these — they're the only domain-specific code in your
 * integration. The agent decides when to call them and reasons over their
 * output. Keep handlers fast and bounded (the agent will call them up to
 * `maxIterations` times).
 */

import type { LlmTool } from './llm-client.js';

export type Tool = LlmTool & {
  /** Handler invoked when the LLM calls the tool.
   * Return any JSON-serializable value (the runtime stringifies it before
   * passing back to the model). Throw on invalid input — the runtime will
   * return the error message to the model so it can retry. */
  handler: (input: unknown) => Promise<unknown>;
};

/**
 * Convenience type: a tool whose input is typed.
 */
export type TypedTool<TInput, TOutput> = LlmTool & {
  handler: (input: TInput) => Promise<TOutput>;
};

/**
 * The four canonical tools we recommend exposing to a drift detector. You can
 * add more, fewer, or replace them entirely — these are conventions, not
 * requirements.
 *
 * Naming convention used in the prompts the agent ships with:
 *   - list_observed_fields(scope)
 *   - inspect_spec_field(scope, field)
 *   - sample_values(scope, field, n)
 *   - diff_against_spec(scope)
 *
 * If you use these names the bundled prompts work out of the box.
 */
export const RECOMMENDED_TOOL_NAMES = [
  'list_observed_fields',
  'inspect_spec_field',
  'sample_values',
  'diff_against_spec',
] as const;
