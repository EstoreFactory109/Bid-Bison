import crypto from 'node:crypto';
import { RETIRED_SP_REPORT_TYPES } from '../constants/sp-reports.js';

/**
 * Which SP-API reports Amazon refuses for a seller's connection, for the seller.
 *
 * ts_pipeline writes `user_credentials.report_access_denied` (shape and lifecycle:
 * ts_pipeline/src/utils/spReportAccess.ts) when a report gets 401/403, usually because the
 * SP-API developer app lacks the role the report needs. Reconnecting fixes it only once the
 * app HAS the role: before that a reconnect changes nothing, so the seller is told it is on
 * our side instead of being sent round in circles. `SP_APP_ROLES` (comma-separated) lists the
 * roles the app has been granted; set it once a missing role is added in Solution Provider
 * Portal.
 */

const REPORT_LABEL: Record<string, string> = {
  GET_SALES_AND_TRAFFIC_REPORT: 'Sales and Traffic',
};

export interface ReportAccessIssue {
  marketplace: string;
  marketplace_id: string;
  report_type: string;
  report: string;
  role: string | null;
  since: number;
  /** 'reconnect' = the app has the role, the seller must re-authorize; 'ours' = nothing for them to do yet. */
  action: 'reconnect' | 'ours';
}

/** Same fingerprint the pipeline stores (sha256 of the refresh token, 12 hex). */
export function tokenFingerprint(refreshToken: string | null | undefined): string {
  return crypto.createHash('sha256').update(String(refreshToken ?? '')).digest('hex').slice(0, 12);
}

export function appRoles(env: string | undefined = process.env['SP_APP_ROLES']): Set<string> {
  return new Set(String(env ?? '').split(',').map((r) => r.trim().toLowerCase()).filter(Boolean));
}

function parse(raw: unknown): Record<string, unknown> {
  if (raw == null || raw === '') return {};
  if (typeof raw === 'object') return raw as Record<string, unknown>;
  try { const v = JSON.parse(String(raw)); return v && typeof v === 'object' ? v : {}; } catch { return {}; }
}

/**
 * Pure: SP-API credential rows (`credential_details`, `report_access_denied`, marketplace)
 * to the issues worth telling the seller. A refusal recorded against an older token is left
 * out: the seller has reconnected since and the pipeline re-asks Amazon on its next run.
 */
export function reportAccessIssues(rows: Array<Record<string, unknown>>, roles: Set<string> = appRoles()): ReportAccessIssue[] {
  const out: ReportAccessIssue[] = [];
  for (const r of rows) {
    const denied = parse(r['report_access_denied']);
    const keys = Object.keys(denied);
    if (!keys.length) continue;
    const fp = tokenFingerprint(String(parse(r['credential_details'])['refresh_token'] ?? ''));
    for (const reportType of keys) {
      // A report Bid Bison no longer fetches is nothing to tell the seller about.
      if (RETIRED_SP_REPORT_TYPES.has(reportType)) continue;
      const e = (denied[reportType] ?? {}) as Record<string, unknown>;
      if (e['token_fp'] && e['token_fp'] !== fp) continue;
      const role = e['role'] ? String(e['role']) : null;
      out.push({
        marketplace: String(r['marketplace'] ?? ''),
        marketplace_id: String(r['marketplace_id'] ?? ''),
        report_type: reportType,
        report: REPORT_LABEL[reportType] ?? reportType.replace(/^GET_|_REPORT$/g, '').replace(/_/g, ' ').toLowerCase(),
        role,
        since: Number(e['first_denied_at'] ?? 0),
        // 'ours' only when the report needs a role our app has not been granted yet. A refusal
        // with no role behind it (wrong region, a revoked or partial authorization) is fixed
        // by the seller reconnecting, so that is what they are asked.
        action: role && !roles.has(role.toLowerCase()) ? 'ours' : 'reconnect',
      });
    }
  }
  return out;
}
