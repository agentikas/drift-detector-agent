/**
 * drift-detector-agent
 *
 * Agentic pattern: keep a code-as-spec in sync with what your system actually
 * receives. The agent reasons over real observations, not external docs, and
 * emits a structured verdict you can turn into a PR (or anything else).
 *
 * @see README.md for the design rationale and examples.
 */

export { runDriftDetector, DEFAULT_SYSTEM_PROMPT } from './agent.js';
export type { RunDriftDetectorArgs } from './agent.js';

export { DEFAULT_CAPS, isCapped } from './caps.js';
export type { Caps } from './caps.js';

export { parseVerdict } from './verdict.js';

export type { Tool, TypedTool } from './tools.js';
export { RECOMMENDED_TOOL_NAMES } from './tools.js';

export type {
  LlmClient,
  LlmRequest,
  LlmResponse,
  LlmMessage,
  LlmContentBlock,
  LlmTool,
} from './llm-client.js';

export type {
  Spec,
  Observation,
  Verdict,
  VerdictMeta,
  DriftType,
  DriftChange,
  AgentEvent,
} from './types.js';
