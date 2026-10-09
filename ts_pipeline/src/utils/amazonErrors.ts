/**
 * amazonErrors.ts
 *
 * Reading the handful of Amazon error responses the requester has to act on,
 * rather than just log. Pure functions so they can be pinned by tests without a
 * database or network.
 */

const UUID = '[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}';

/**
 * The report id inside an Amazon Ads v3 "425 Too Early" duplicate-request error.
 *
 * Amazon answers a POST /reporting/reports whose configuration and date range
 * match a report that is still being built with 425 and a body such as
 *   { "code": "425", "detail": "The Request is a duplicate of : 1b2c3d4e-…" }
 * That report IS the one we asked for, so the event can adopt its id and let the
 * downloader collect it, instead of failing the event after three retries.
 *
 * Accepts the response body in any shape axios hands back (object, string,
 * Buffer). Returns null when no id can be found.
 */
export function extractDuplicateReportId(body: unknown): string | null {
  let text: string;
  if (body == null) return null;
  if (typeof body === 'string') text = body;
  else if (Buffer.isBuffer(body)) text = body.toString('utf8');
  else {
    try { text = JSON.stringify(body); } catch { return null; }
  }

  // Prefer a UUID anywhere after "duplicate"; Amazon's report ids are UUIDs.
  const afterDup = text.split(/duplicate/i).slice(1).join(' ');
  if (afterDup) {
    const uuid = afterDup.match(new RegExp(UUID));
    if (uuid) return uuid[0];
    // Fallback: whatever id-like token follows "of :" / "of:".
    const loose = afterDup.match(/of\s*:?\s*["']?([A-Za-z0-9][A-Za-z0-9_-]{7,})/);
    if (loose) return loose[1];
  }
  return null;
}

/**
 * An actionable explanation for an SP-API 401/403 on createReport.
 *
 * A 403 from the Reports API on ONE report type while the seller's other reports
 * go through is a role problem, not a token problem: the token and the endpoint
 * are shared by every report type. Either the developer app was never granted the
 * role that report needs, or it was granted after the seller authorized and the
 * seller has not re-authorized since (an authorization only carries the roles the
 * app had at the time).
 */
export function spReportForbiddenMessage(reportType: string, status: number | undefined): string {
  const rt = (reportType || '').toUpperCase();
  const code = status ?? 403;

  if (rt === 'GET_SALES_AND_TRAFFIC_REPORT') {
    return (
      `SP-API refused GET_SALES_AND_TRAFFIC_REPORT (${code}). The Sales & Traffic business report ` +
      `needs the "Brand Analytics" role on the SP-API developer app, and the seller must ` +
      `re-authorize SP-API after that role is granted. Other SP-API reports are unaffected. ` +
      `Fix: confirm the role in Solution Provider Portal, then reconnect SP-API in Settings.`
    );
  }

  return (
    `SP-API refused ${rt || 'the report'} (${code}): the developer app lacks the role this report ` +
    `needs, or the seller authorized before the role was added — reconnect SP-API in Settings. ` +
    `If EVERY SP-API report fails this way, check the seller authorized the right region ` +
    `(NA/EU/FE) for this marketplace.`
  );
}
