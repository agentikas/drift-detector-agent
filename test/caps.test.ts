import { describe, expect, it } from 'vitest';
import { DEFAULT_CAPS, isCapped } from '../src/caps.js';

describe('DEFAULT_CAPS', () => {
  it('exposes sensible starting points', () => {
    expect(DEFAULT_CAPS.maxIterations).toBe(8);
    expect(DEFAULT_CAPS.maxTokens).toBe(60_000);
  });
});

describe('isCapped', () => {
  it('is not capped under both limits', () => {
    expect(isCapped({ iterations: 3, tokens: 10_000 }, DEFAULT_CAPS)).toEqual({ capped: false });
  });

  it('is capped when iterations >= max', () => {
    const r = isCapped({ iterations: 8, tokens: 100 }, DEFAULT_CAPS);
    expect(r).toEqual({ capped: true, which: 'iterations' });
  });

  it('is capped when tokens >= max', () => {
    const r = isCapped({ iterations: 2, tokens: 60_000 }, DEFAULT_CAPS);
    expect(r).toEqual({ capped: true, which: 'tokens' });
  });

  it('iterations cap takes precedence when both hit', () => {
    const r = isCapped({ iterations: 99, tokens: 999_999 }, DEFAULT_CAPS);
    expect(r).toEqual({ capped: true, which: 'iterations' });
  });
});
