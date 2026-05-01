import { describe, expect, it } from 'vitest';
import { parseVerdict } from '../src/verdict.js';
import type { VerdictMeta } from '../src/types.js';

const meta: VerdictMeta = {
  iterationsUsed: 3,
  tokensInput: 1234,
  tokensOutput: 567,
  stopReason: 'end_turn',
  durationMs: 100,
};

describe('parseVerdict', () => {
  it('parses a clean JSON object', () => {
    const v = parseVerdict(
      `{"driftDetected":true,"changes":[{"type":"field_renamed","scope":"users","from":"first_name","to":"firstName","evidence":"38/40 observations","confidence":0.92}],"summary":"x"}`,
      meta,
    );
    expect(v.driftDetected).toBe(true);
    expect(v.changes).toHaveLength(1);
    expect(v.changes[0]?.confidence).toBe(0.92);
    expect(v.meta).toEqual(meta);
  });

  it('tolerates code fences and surrounding prose', () => {
    const v = parseVerdict(
      'Here is my verdict:\n```json\n{"driftDetected":false,"changes":[],"summary":"clean"}\n```\nDone.',
      meta,
    );
    expect(v.driftDetected).toBe(false);
    expect(v.summary).toBe('clean');
  });

  it('clamps confidence to [0, 1]', () => {
    const v = parseVerdict(
      `{"changes":[{"type":"x","scope":"y","evidence":"e","confidence":2.5}]}`,
      meta,
    );
    expect(v.changes[0]?.confidence).toBe(1);
  });

  it('returns safe empty verdict on garbage input', () => {
    const v = parseVerdict('the model said nothing useful', meta);
    expect(v.driftDetected).toBe(false);
    expect(v.changes).toEqual([]);
    expect(v.summary).toContain('parseable');
  });

  it('snake_case keys are accepted as fallback', () => {
    const v = parseVerdict(`{"drift_detected":true,"changes":[],"summary":"snake"}`, meta);
    expect(v.driftDetected).toBe(true);
  });

  it('infers driftDetected from non-empty changes if missing', () => {
    const v = parseVerdict(
      `{"changes":[{"type":"x","scope":"y","evidence":"e","confidence":0.9}]}`,
      meta,
    );
    expect(v.driftDetected).toBe(true);
  });
});
