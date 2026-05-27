/** Normalize JWT / route param ids to a positive integer primary key. */
export function parseUserId(id: string | number | undefined | null): number | null {
  if (id === undefined || id === null) return null;
  if (typeof id === 'number' && Number.isFinite(id) && id > 0) return Math.trunc(id);
  const n = Number.parseInt(String(id).trim(), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}
