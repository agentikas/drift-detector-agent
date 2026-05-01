/**
 * Resource caps for the agent loop.
 *
 * Why two caps in parallel? They protect against different failure modes:
 *   - `maxIterations` limits "how many times the model thinks" (catches
 *     infinite tool-use loops, indecisive agents)
 *   - `maxTokens` limits "how much the model reads/writes per loop"
 *     (catches huge tool results blowing up the context)
 *
 * Either alone has a hole: a single iteration with a 500k-token context
 * still costs $$$, and 50 iterations of 100 tokens each can fish forever.
 *
 * When a cap is hit, the agent does NOT abort — it gets one final iteration
 * with tools disabled and a system message asking it to emit a verdict with
 * the evidence it has so far, marked low-confidence. This converts cap-hit
 * into graceful degradation instead of error.
 */

export type Caps = {
  /** Max number of LLM calls in the loop, including the final no-tools turn.
   * Recommended starting point: 8. Tune after observing real runs. */
  maxIterations: number;
  /** Max total tokens (input + output, summed across iterations). Recommended
   * starting point: 60_000. */
  maxTokens: number;
};

export const DEFAULT_CAPS: Caps = {
  maxIterations: 8,
  maxTokens: 60_000,
};

export function isCapped(used: { iterations: number; tokens: number }, caps: Caps):
  | { capped: true; which: 'iterations' | 'tokens' }
  | { capped: false } {
  if (used.iterations >= caps.maxIterations) {
    return { capped: true, which: 'iterations' };
  }
  if (used.tokens >= caps.maxTokens) {
    return { capped: true, which: 'tokens' };
  }
  return { capped: false };
}
