/**
 * json.util.ts — tolerant JSON column readers. Leaf module: imports nothing.
 */

/**
 * A JSON column value parsed, or `fb`. Any falsy value (null, undefined, '', 0, false)
 * gives `fb`; a non-string value is returned as is; unparseable text gives `fb`.
 */
export function safeJson<T>(v: unknown, fb: T): T {
  if (!v) return fb;
  if (typeof v !== 'string') return v as T;
  try { return JSON.parse(v) as T; } catch { return fb; }
}
