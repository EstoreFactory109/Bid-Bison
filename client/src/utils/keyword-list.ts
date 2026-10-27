/**
 * Keywords typed or pasted into a box: one per line or separated by commas, trimmed, inner
 * spaces collapsed, duplicates (any case) dropped. "a,b,c" used to be added as ONE keyword.
 */
export function splitKeywordList(text: string | null | undefined): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of String(text ?? "").split(/[,\n\r]+/)) {
    const k = raw.trim().replace(/\s+/g, " ");
    if (!k || seen.has(k.toLowerCase())) continue;
    seen.add(k.toLowerCase());
    out.push(k);
  }
  return out;
}
