/**
 * spReportAccess.ts
 *
 * Remembers which SP-API report types Amazon refuses (401/403) for a seller's
 * SP-API connection, so the pipeline stops asking every day and the backend can
 * tell the seller what is wrong.
 *
 * WHERE IT LIVES
 * Tenant `user_credentials.report_access_denied` (TEXT, JSON) on the SP-API row
 * of the marketplace, added by backend/src/migration/user_migrations/
 * user_credentials.ts. NULL means no report type is known to be refused. Shape:
 *
 *   {
 *     "GET_SALES_AND_TRAFFIC_REPORT": {
 *       "status": 403,                       // Amazon's HTTP status
 *       "role": "Brand Analytics",           // SP-API role the report needs, null if not mapped
 *       "first_denied_at": 1761100000,       // Unix seconds, first refusal in this streak
 *       "last_denied_at":  1761300000,       // Unix seconds, latest refusal Amazon actually sent
 *       "next_check_at":   1761382800,       // Unix seconds, earliest the pipeline asks Amazon again
 *       "denials": 3,                        // refusals in this streak
 *       "token_fp": "9f2c4e1a0b7d",          // fingerprint of the refresh token Amazon refused
 *       "amazon": "{\"errors\":[...]}"       // Amazon's body, first 300 chars
 *     }
 *   }
 *
 * LIFECYCLE
 *  - A refusal adds/updates the entry and fails that report's pending events
 *    with ACCESS_DENIED_NOTE_PREFIX in `system_event_processes.note`.
 *  - Until `next_check_at`, events of that report are failed the same way
 *    WITHOUT calling Amazon (the seeder re-seeds them once a day).
 *  - A reconnect gives the seller a new refresh token, so `token_fp` no longer
 *    matches and the very next event asks Amazon again, whatever next_check_at.
 *  - The first createReport Amazon accepts removes the entry (NULL when empty).
 */

import crypto from 'crypto';

/** Prefix on system_event_processes.note for events failed by a refused report type. */
export const ACCESS_DENIED_NOTE_PREFIX = '[SP_ACCESS_DENIED]';

/**
 * Hours before a refused report type is asked again with the same token. Just
 * under a day so the probe lines up with the seeder's once-a-day re-seed (UTC
 * midnight for SP-API) instead of missing it by minutes and slipping a day.
 */
export const ACCESS_DENIED_RECHECK_HOURS = Math.max(1, Number(process.env.SP_ACCESS_DENIED_RECHECK_HOURS ?? 23) || 23);

/**
 * The SP-API role each report type needs, where confirmed in Amazon's docs.
 * GET_SALES_AND_TRAFFIC_REPORT: "Role: Brand Analytics"
 * (https://developer-docs.amazon.com/sp-api/docs/report-type-values-analytics).
 */
export const SP_REPORT_ROLE: Record<string, string> = {
  GET_SALES_AND_TRAFFIC_REPORT: 'Brand Analytics',
};

export interface ReportAccessEntry {
  status: number;
  role: string | null;
  first_denied_at: number;
  last_denied_at: number;
  next_check_at: number;
  denials: number;
  token_fp: string;
  amazon: string;
}

export type ReportAccessMap = Record<string, ReportAccessEntry>;

/** Short, non-reversible fingerprint of a refresh token. */
export function tokenFingerprint(refreshToken: string | null | undefined): string {
  return crypto.createHash('sha256').update(String(refreshToken ?? '')).digest('hex').slice(0, 12);
}

/** The stored column value as a map; anything unreadable is treated as empty. */
export function parseAccessMap(raw: unknown): ReportAccessMap {
  if (raw == null || raw === '') return {};
  let v: unknown = raw;
  if (typeof raw === 'string') {
    try { v = JSON.parse(raw); } catch { return {}; }
  }
  if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
  const out: ReportAccessMap = {};
  for (const [k, e] of Object.entries(v as Record<string, unknown>)) {
    if (e && typeof e === 'object') out[k.toUpperCase()] = e as ReportAccessEntry;
  }
  return out;
}

/** The value to write back: NULL when nothing is refused. */
export function serializeAccessMap(map: ReportAccessMap): string | null {
  return Object.keys(map).length ? JSON.stringify(map) : null;
}

/**
 * Whether to ask Amazon for this report type now. Yes when nothing is recorded,
 * when the seller has reconnected since (new refresh token), or once
 * next_check_at has passed.
 */
export function shouldAskAmazon(entry: ReportAccessEntry | undefined, tokenFp: string, nowSec: number): boolean {
  if (!entry) return true;
  if (entry.token_fp !== tokenFp) return true;
  return !(Number(entry.next_check_at) > nowSec);
}

/** The map with one more refusal of `reportType` recorded. */
export function recordDenial(
  map: ReportAccessMap,
  reportType: string,
  args: { status: number; tokenFp: string; nowSec: number; amazon: string },
): ReportAccessMap {
  const rt = reportType.toUpperCase();
  const prev = map[rt];
  // A new token means a new authorization: start a new streak.
  const sameStreak = prev && prev.token_fp === args.tokenFp;
  return {
    ...map,
    [rt]: {
      status:          args.status,
      role:            SP_REPORT_ROLE[rt] ?? null,
      first_denied_at: sameStreak ? prev.first_denied_at : args.nowSec,
      last_denied_at:  args.nowSec,
      next_check_at:   args.nowSec + ACCESS_DENIED_RECHECK_HOURS * 3600,
      denials:         sameStreak ? (Number(prev.denials) || 0) + 1 : 1,
      token_fp:        args.tokenFp,
      amazon:          args.amazon.substring(0, 300),
    },
  };
}

/** The map without `reportType` (Amazon accepted it). */
export function clearDenial(map: ReportAccessMap, reportType: string): ReportAccessMap {
  const rt = reportType.toUpperCase();
  if (!(rt in map)) return map;
  const { [rt]: _gone, ...rest } = map;
  return rest;
}

/** The note written on each event failed because the report type is refused. */
export function accessDeniedNote(advice: string, amazon: string, skipped: boolean): string {
  const how = skipped ? 'not re-sent, refused earlier with this connection' : `Amazon: ${amazon}`;
  return `${ACCESS_DENIED_NOTE_PREFIX} ${advice} | ${how}`;
}
