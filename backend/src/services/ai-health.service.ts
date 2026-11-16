/**
 * ai-health.service.ts
 *
 * One row per account and marketplace the AI manages (an active AI strategy, or Autopilot set
 * up), with the facts that decide whether it can be trusted today: report data fresh, checks
 * running, Amazon accepting the changes, the connection, strategies that are empty or overlap,
 * the circuit breaker, and the AI's results. Feeds the admin AI Health page
 * (`GET /admin/ai-health`) and the daily team alert (problems only, to NOTIFY_EMAILS).
 *
 * Read-only. Each tenant is read on its own; one that cannot be read is listed as such rather
 * than dropped, so an outage never makes the list look healthier.
 */

import type { Pool, RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import { isBreakerPause } from '../utils/autopilot-guard.util.js';
import { problemsOf, sortRows, type AiHealthFacts, type AiHealthProblem } from '../utils/ai-health.util.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { sendAiHealthAlert } from './mail.service.js';
import { nowSec, todayYmd as todayUtc } from '../utils/time.util.js';
import { NEWEST_REPORT_DAY_SQL } from '../utils/report-day-sql.util.js';

export interface AiHealthRow extends AiHealthFacts {
  user_id: number;
  name: string;
  email: string;
  marketplace_id: string;
  marketplace: string;
  problems: AiHealthProblem[];
}

export interface AiHealthReport {
  generated_at: number;
  accounts: number;
  with_errors: number;
  with_warnings: number;
  rows: AiHealthRow[];
}

const CACHE_MS = 10 * 60_000;
const CONCURRENCY = 5;
let cache: { at: number; value: AiHealthReport } | null = null;


const marketplaceName = (id: string): string => getMarketplaceById(id)?.name ?? id;

type Q = [RowDataPacket[]];
const none = [[]] as unknown as Q;

/**
 * One tenant's AI scope: its active AI strategies, its Autopilot settings (on), and the
 * marketplaces either covers (a person's Autopilot pause does not count, a breaker pause does). Shared with the AI progress report. Unreadable tables count as none.
 */
export async function aiMarketsOf(tp: Pool): Promise<{ masters: RowDataPacket[]; autopilot: RowDataPacket[]; markets: string[] }> {
  const [masters] = await tp.query<RowDataPacket[]>(
    `SELECT m.id, m.marketplace_id, m.rule_type, m.campaign_list,
            (SELECT COUNT(*) FROM rule_management r WHERE r.master_rule_id = m.id AND r.deleted_at IS NULL) AS subs
       FROM master_rule_data m
      WHERE m.rule_mode = 'AI_STRATEGY' AND m.rule_status = 'ACTIVE' AND m.deleted_at IS NULL`,
  ).catch(() => none);
  const [autopilot] = await tp.query<RowDataPacket[]>(
    `SELECT marketplace_id, mode, paused_at, paused_reason FROM autopilot_settings WHERE mode IN ('auto','suggest')`,
  ).catch(() => none);
  // Autopilot paused by a person (seller or admin) is not managing anything, so it does not put a
  // marketplace in scope on its own; a circuit-breaker pause does, since that is a fault to watch.
  // Its settings row stays in `autopilot` so a marketplace kept in scope by a strategy shows it paused.
  const autopilotOn = autopilot.filter((a) => a['paused_at'] == null || isBreakerPause(a['paused_reason'] as string | null));
  const markets = [...new Set<string>([
    ...masters.map((m) => String(m['marketplace_id'] ?? '')),
    ...autopilotOn.map((a) => String(a['marketplace_id'] ?? '')),
  ].filter(Boolean))];
  return { masters, autopilot, markets };
}

/**
 * Accounts the AI is meant to be working for today: sellers/organizations with background
 * work running (not cut off for having no card) and a live plan (agency clients and the ESF
 * Pro plan have no Stripe state). A lapsed account's stale data is not a fault.
 */
export async function aiManagedUsers(): Promise<RowDataPacket[]> {
  const [users] = await pool.query<RowDataPacket[]>(
    `SELECT id, name, email, db_name FROM users
      WHERE deleted_at IS NULL AND user_type IN (3, 4)
        AND db_name IS NOT NULL AND db_name <> '' AND migration_status = 1
        AND data_fetch_paused_at IS NULL
        AND (parent <> 0 OR managed_plan_at IS NOT NULL OR stripe_status IN ('trialing','active','canceling','past_due'))
      ORDER BY id`,
  );
  return users;
}

/** The rows for one tenant: every marketplace with an active AI strategy or Autopilot settings. */
async function tenantRows(u: RowDataPacket): Promise<AiHealthRow[]> {
  const dbName = String(u['db_name']);
  const tp = getTenantPool(dbName);
  const { masters, autopilot, markets } = await aiMarketsOf(tp);
  const rows: AiHealthRow[] = [];

  for (const mkt of markets) {
    const mine = masters.filter((m) => String(m['marketplace_id']) === mkt);
    const ids = mine.map((m) => Number(m['id']));
    const holders = new Map<string, number>();
    for (const m of mine) {
      // Only bid strategies fight each other; a harvesting or stock rule beside them is normal.
      if (String(m['rule_type'] ?? 'bid') !== 'bid') continue;
      let list: Record<string, unknown> = {};
      try { list = JSON.parse(String(m['campaign_list'] ?? '{}')) as Record<string, unknown>; } catch { /* unreadable list holds nothing */ }
      for (const c of Object.keys(list ?? {})) holders.set(c, (holders.get(c) ?? 0) + 1);
    }
    const ap = autopilot.find((a) => String(a['marketplace_id']) === mkt);

    const [newest, lastCheck, failed, sent, refusal, conn, verdicts] = await Promise.all([
      tp.query<RowDataPacket[]>(
        NEWEST_REPORT_DAY_SQL,
        [mkt, mkt, mkt]).catch(() => none),
      tp.query<RowDataPacket[]>(
        `SELECT MAX(finished_at) AS at FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done' AND \`trigger\` = 'schedule'`,
        [mkt]).catch(() => none),
      tp.query<RowDataPacket[]>(
        `SELECT MAX(created_at) AS at FROM ai_check_runs WHERE marketplace_id = ? AND status = 'failed'`, [mkt]).catch(() => none),
      ids.length
        ? tp.query<RowDataPacket[]>(
          `SELECT SUM(status = 'success') AS ok, SUM(status = 'failed') AS bad FROM adv_applied_rule_logs
            WHERE marketplace_id = ? AND rule_type = 'bid' AND date >= DATE_SUB(UTC_DATE(), INTERVAL 7 DAY)
              AND master_rule_id IN (SELECT id FROM master_rule_data WHERE rule_mode = 'AI_STRATEGY')`,
          [mkt]).catch(() => none)
        : Promise.resolve(none),
      ids.length
        ? tp.query<RowDataPacket[]>(
          `SELECT remark, COUNT(*) AS n FROM adv_applied_rule_logs
            WHERE marketplace_id = ? AND rule_type = 'bid' AND status = 'failed' AND date >= DATE_SUB(UTC_DATE(), INTERVAL 7 DAY)
              AND master_rule_id IN (SELECT id FROM master_rule_data WHERE rule_mode = 'AI_STRATEGY')
            GROUP BY remark ORDER BY n DESC LIMIT 1`,
          [mkt]).catch(() => none)
        : Promise.resolve(none),
      tp.query<RowDataPacket[]>(
        `SELECT reconnect_reason FROM user_credentials
          WHERE credential_type = 'Advertising-API' AND marketplace_id = ? AND deleted_at IS NULL AND reconnect_required_at IS NOT NULL LIMIT 1`,
        [mkt]).catch(() => none),
      tp.query<RowDataPacket[]>(
        `SELECT CASE WHEN verdict = 'flat' AND reason LIKE 'Only % clicks in %' THEN 'too_few' ELSE verdict END AS v, COUNT(*) AS n
           FROM bid_outcomes WHERE marketplace_id = ? GROUP BY v`, [mkt]).catch(() => none),
    ]);

    const by: Record<string, number> = {};
    for (const r of verdicts[0]) by[String(r['v'])] = Number(r['n']) || 0;
    const lastAt = Number(lastCheck[0][0]?.['at']) || null;
    const failedAt = Number(failed[0][0]?.['at']) || null;
    const ok = Number(sent[0][0]?.['ok']) || 0;
    const bad = Number(sent[0][0]?.['bad']) || 0;

    const facts: AiHealthFacts = {
      data_through: String(newest[0][0]?.['d'] ?? '') || null,
      today: todayUtc(),
      active_strategies: mine.length,
      empty_strategies: mine.filter((m) => !Number(m['subs'])).length,
      overlapping_campaigns: [...holders.values()].filter((n) => n > 1).length,
      last_check_at: lastAt,
      last_failed_at: failedAt && (!lastAt || failedAt > lastAt) ? failedAt : null,
      sent_7d: ok + bad,
      refused_7d: bad,
      top_refusal: refusal[0][0]?.['remark'] ? String(refusal[0][0]['remark']).slice(0, 160) : null,
      reconnect_reason: conn[0][0] ? String(conn[0][0]['reconnect_reason'] ?? 'flagged') : null,
      autopilot_status: ap ? (ap['paused_at'] != null ? 'paused' : String(ap['mode'])) : null,
      breaker_paused: !!ap && ap['paused_at'] != null && isBreakerPause(ap['paused_reason'] as string | null),
      worked: by['worked'] ?? 0,
      flat: by['flat'] ?? 0,
      worse: by['worse'] ?? 0,
    };
    rows.push({
      ...facts,
      user_id: Number(u['id']), name: String(u['name'] ?? ''), email: String(u['email'] ?? ''),
      marketplace_id: mkt, marketplace: marketplaceName(mkt),
      problems: problemsOf(facts, nowSec()),
    });
  }
  return rows;
}

export const aiHealthService = {
  async report(opts: { fresh?: boolean } = {}): Promise<AiHealthReport> {
    if (!opts.fresh && cache && Date.now() - cache.at < CACHE_MS) return cache.value;

    const users = await aiManagedUsers();
    const rows: AiHealthRow[] = [];
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < users.length) {
        const u = users[next++]!;
        try {
          rows.push(...await tenantRows(u));
        } catch (err) {
          logger.warn(`ai-health: could not read user=${String(u['id'])}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(CONCURRENCY, users.length) }, worker));

    const sorted = sortRows(rows);
    const value: AiHealthReport = {
      generated_at: nowSec(),
      accounts: new Set(sorted.map((r) => r.user_id)).size,
      with_errors: sorted.filter((r) => r.problems.some((p) => p.level === 'error')).length,
      with_warnings: sorted.filter((r) => r.problems.length && !r.problems.some((p) => p.level === 'error')).length,
      rows: sorted,
    };
    cache = { at: Date.now(), value };
    return value;
  },

  /** The daily team alert (email-sequence job `ai-health-alert`). */
  async sendDailyAlert(): Promise<void> {
    const r = await this.report({ fresh: true });
    const base = (process.env['APP_URL'] ?? 'https://members.bidbison.com/dashboard').replace(/\/dashboard\/?$/, '');
    await sendAiHealthAlert({ accounts: r.accounts, rows: r.rows, pageUrl: `${base}/ai-health` });
    logger.info(`ai-health: alert sent (${r.accounts} accounts, ${r.with_errors} with errors, ${r.with_warnings} with warnings)`);
  },
};
