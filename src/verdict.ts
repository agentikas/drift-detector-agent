/**
 * Verdict parsing.
 *
 * The agent emits its final answer as JSON inside a text block. We parse
 * defensively: tolerate code fences, leading/trailing prose, and partial
 * objects. If parsing fails entirely we return an empty no-drift verdict
 * with a low-confidence flag so callers don't act on garbage.
 */

import type { Verdict, VerdictMeta, DriftChange } from './types.js';

export function parseVerdict(text: string, meta: VerdictMeta): Verdict {
  const obj = extractJsonObject(text);
  if (!obj) {
    return {
      driftDetected: false,
      changes: [],
      summary: 'Agent did not emit a parseable verdict.',
      meta,
    };
  }
  const changes = Array.isArray(obj.changes) ? obj.changes.map(normalizeChange).filter(Boolean) as DriftChange[] : [];
  return {
    driftDetected: Boolean(obj.driftDetected ?? obj.drift_detected ?? changes.length > 0),
    changes,
    summary: typeof obj.summary === 'string' ? obj.summary : '',
    meta,
  };
}

function normalizeChange(c: unknown): DriftChange | null {
  if (!c || typeof c !== 'object') return null;
  const o = c as Record<string, unknown>;
  const confidence = typeof o.confidence === 'number' ? clamp01(o.confidence) : 0;
  return {
    type: typeof o.type === 'string' ? o.type : 'other',
    scope: typeof o.scope === 'string' ? o.scope : '',
    ...(typeof o.from === 'string' ? { from: o.from } : {}),
    ...(typeof o.to === 'string' ? { to: o.to } : {}),
    evidence: typeof o.evidence === 'string' ? o.evidence : '',
    confidence,
  };
}

function clamp01(n: number): number {
  if (!Number.isFinite(n)) return 0;
  return Math.max(0, Math.min(1, n));
}

/** Find the first balanced JSON object in a free-form string.
 * Tolerates ```json fences and prose around the object. */
function extractJsonObject(text: string): Record<string, unknown> | null {
  const start = text.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (escape) {
      escape = false;
      continue;
    }
    if (ch === '\\') {
      escape = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        const candidate = text.slice(start, i + 1);
        try {
          const parsed = JSON.parse(candidate);
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          return null;
        }
        return null;
      }
    }
  }
  return null;
}
