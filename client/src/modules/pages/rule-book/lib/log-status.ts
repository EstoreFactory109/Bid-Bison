/**
 * The Status badge of a rule log row (Action Logs).
 *
 * Stored statuses stay as they are; only the label is chosen here, so rows written before this
 * read right too. A stock rule files three kinds of rows under `skipped` (nothing sent to Amazon)
 * that sellers read as "nothing will happen" (That Mouse, Dec 2026):
 *   - the run summary ("Checked 139 products: ...", no ASIN)              -> Summary
 *   - "Pause pending: ..." (below the level one day, paused if still below
 *     on the next daily run)                                              -> Will pause tomorrow
 *   - "Waiting for the resume level" / "Kept paused by another stock rule" -> Stays paused
 * Everything else under `skipped` is a real skip.
 */
export interface LogStatusView { label: string; cls: string; hint?: string }

export function logStatusOf(record: { status?: unknown; display_change_text?: unknown; asin?: unknown }): LogStatusView {
  const status = record?.status;
  const text = String(record?.display_change_text ?? "");
  if (status === "success") return { label: "Applied", cls: "badge-light-success" };
  if (status === "dry_run") return { label: "Test", cls: "badge-light-warning" };
  if (status === "failed") return { label: "Failed", cls: "badge-light-danger" };
  if (status === "skipped") {
    if (!String(record?.asin ?? "").trim() && /^Checked \d+ products?:/.test(text)) {
      return { label: "Summary", cls: "badge-light-primary", hint: "What this run checked and did" };
    }
    if (text.startsWith("Pause pending")) {
      return { label: "Will pause tomorrow", cls: "badge-light-warning", hint: "Below the pause level today: the ads are paused on the next daily run if stock is still below it" };
    }
    if (text.startsWith("Waiting for the resume level") || text.startsWith("Kept paused by another stock rule")) {
      return { label: "Stays paused", cls: "badge-light-info", hint: "The ads stay paused until stock reaches the re-enable level" };
    }
    return { label: "Skipped", cls: "badge-light-info" };
  }
  // Legacy rows stored status as int 0 (the value was lost): a neutral dash, not a raw "0".
  return { label: "-", cls: "badge-light" };
}
