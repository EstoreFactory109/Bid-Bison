/**
 * A lazy page whose JS chunk cannot be fetched (usually because a new deploy replaced
 * the hashed file names while this tab was open) throws on render. Reloading once picks
 * up the new index.html and its chunks. The timestamp in sessionStorage stops a reload
 * loop when the chunk is genuinely unavailable (offline, CDN down).
 */

const RELOAD_KEY = "chunk_reload_at";
const RELOAD_GUARD_MS = 30_000;

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const name = (error as { name?: string })?.name ?? "";
  const message = String((error as { message?: string })?.message ?? error);
  return (
    name === "ChunkLoadError" ||
    /Failed to fetch dynamically imported module/i.test(message) ||
    /error loading dynamically imported module/i.test(message) ||
    /Importing a module script failed/i.test(message) ||
    /Loading (CSS )?chunk [\w-]+ failed/i.test(message)
  );
}

/** Reloads the page once for a chunk-load error. Returns true when a reload was started. */
export function reloadOnceForChunkError(error: unknown): boolean {
  if (!isChunkLoadError(error)) return false;
  try {
    const last = Number(sessionStorage.getItem(RELOAD_KEY) || 0);
    if (last && Date.now() - last < RELOAD_GUARD_MS) return false;
    sessionStorage.setItem(RELOAD_KEY, String(Date.now()));
  } catch {
    // Storage blocked: reloading without a guard could loop, so do not reload.
    return false;
  }
  window.location.reload();
  return true;
}
