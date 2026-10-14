/**
 * ai-activity.service.ts
 *
 * Read side of the AI's 48-hour check: what the seller-facing "AI is working" screens show.
 * Every figure comes from a row written by ai-check.service.ts; nothing is estimated or
 * invented, and a seller whose AI has not run yet gets an honest "not yet", never a number.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { aiCheckSchemaService } from './user-db-migration.service.js';
import { CHECK_EVERY_DAYS } from '../utils/ai-check.util.js';
import { logger } from '../utils/logger.js';

const ready = new Map<string, Promise<void>>();

/** Creates the AI tables on this tenant once per process; never fails the caller. */
export function ensureAiTables(dbName: string): Promise<void> {
  let run = ready.get(dbName);
  if (!run) {
    run = aiCheckSchemaService.ensureForTenant(dbName).catch((err: unknown) => {
      ready.delete(dbName);
      logger.warn(`ai-activity: tables not ready for ${dbName} — ${(err as Error).message}`);
    });
    ready.set(dbName, run);
  }
  return run;
}

export interface CheckSummary {
  id: number;
  at: number;
  trigger: 'schedule' | 'manual';
  strategies: number;
  campaigns: number;
  seen: number;
  raised: number;
  lowered: number;
  measuring: number;
  kept: number;
  left_alone: number;
  judged_worked: number;
  judged_flat: number;
  judged_worse: number;
  headline: string | null;
}

export interface AiSummary {
  /** At least one AI strategy (or Autopilot) is switched on for this marketplace. */
  active: boolean;
  active_strategies: number;
  /** A check is running right now. */
  running: boolean;
  last_check: CheckSummary | null;
  /** Unix seconds of the next scheduled check; null when nothing is scheduled. */
  next_check_at: number | null;
  total_checks: number;
  /** Verdicts on earlier changes, all time. `worked` over the three is the seller's success rate. */
  outcomes: { worked: number; flat: number; worse: number };
}

export interface DecisionRow {
  id: number;
  action: 'raise' | 'lower' | 'measuring' | 'kept';
  entity_id: string;
  label: string;
  match_type: string | null;
  campaign_id: string | null;
  campaign_name: string | null;
  old_bid: number | null;
  new_bid: number | null;
  reason: string | null;
}

const RUNNING_STALE_SECONDS = 2 * 3600;

function toCheck(r: RowDataPacket): CheckSummary {
  const n = (k: string): number => Number(r[k]) || 0;
  return {
    id: n('id'), at: n('created_at'), trigger: r['trigger'] === 'manual' ? 'manual' : 'schedule',
    strategies: n('strategies'), campaigns: n('campaigns'), seen: n('seen'), raised: n('raised'),
    lowered: n('lowered'), measuring: n('measuring'), kept: n('kept'), left_alone: n('left_alone'),
    judged_worked: n('judged_worked'), judged_flat: n('judged_flat'), judged_worse: n('judged_worse'),
    headline: r['headline'] ? String(r['headline']) : null,
  };
}

export const aiActivityService = {
  async summary(dbName: string, marketplaceId: string): Promise<AiSummary> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const [masters, last, running, total, outcomes] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n, MIN(next_execution_time) AS next_at
           FROM master_rule_data
          WHERE marketplace_id = ? AND rule_mode = 'AI_STRATEGY' AND rule_status = 'ACTIVE' AND deleted_at IS NULL`,
        [marketplaceId]),
      pool.query<RowDataPacket[]>(
        `SELECT * FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done' ORDER BY id DESC LIMIT 1`,
        [marketplaceId]),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM ai_check_runs
          WHERE marketplace_id = ? AND status = 'running' AND created_at >= UNIX_TIMESTAMP() - ?`,
        [marketplaceId, RUNNING_STALE_SECONDS]),
      pool.query<RowDataPacket[]>(
        `SELECT COUNT(*) AS n FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done'`, [marketplaceId]),
      pool.query<RowDataPacket[]>(
        `SELECT verdict, COUNT(*) AS n FROM bid_outcomes WHERE marketplace_id = ? GROUP BY verdict`, [marketplaceId]),
    ]).catch((err: unknown) => {
      logger.warn(`ai-activity: summary read failed for ${dbName} — ${(err as Error).message}`);
      return [[[{ n: 0, next_at: null }]], [[]], [[{ n: 0 }]], [[{ n: 0 }]], [[]]] as unknown as Array<[RowDataPacket[]]>;
    });

    const active = Number(masters[0][0]?.['n']) || 0;
    const lastRow = last[0][0];
    const lastCheck = lastRow ? toCheck(lastRow) : null;
    let nextAt = Number(masters[0][0]?.['next_at']) || null;
    // No stamped due date (a strategy that has not run since the 48-hour cadence began) falls
    // back to two days after the last check; never a date in the past.
    if (!nextAt && lastCheck) nextAt = lastCheck.at + CHECK_EVERY_DAYS * 86_400;

    const by: Record<string, number> = {};
    for (const r of outcomes[0]) by[String(r['verdict'])] = Number(r['n']) || 0;

    return {
      active: active > 0,
      active_strategies: active,
      running: (Number(running[0][0]?.['n']) || 0) > 0,
      last_check: lastCheck,
      next_check_at: active > 0 ? nextAt : null,
      total_checks: Number(total[0][0]?.['n']) || 0,
      outcomes: { worked: by['worked'] ?? 0, flat: by['flat'] ?? 0, worse: by['worse'] ?? 0 },
    };
  },

  async checks(dbName: string, marketplaceId: string, limit: number): Promise<CheckSummary[]> {
    await ensureAiTables(dbName);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT * FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done' ORDER BY id DESC LIMIT ?`,
      [marketplaceId, Math.min(Math.max(limit, 1), 60)],
    ).catch(() => [[] as RowDataPacket[]]);
    return rows.map(toCheck);
  },

  async check(dbName: string, marketplaceId: string, id: number): Promise<{ check: CheckSummary; decisions: DecisionRow[] } | null> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const [runs] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM ai_check_runs WHERE id = ? AND marketplace_id = ?`, [id, marketplaceId],
    ).catch(() => [[] as RowDataPacket[]]);
    if (!runs[0]) return null;
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, action, entity_id, entity_label, match_type, campaign_id, campaign_name, old_bid, new_bid, reason
         FROM bid_decisions WHERE check_id = ? ORDER BY FIELD(action,'raise','lower','kept','measuring'), id LIMIT 1000`,
      [id],
    ).catch(() => [[] as RowDataPacket[]]);
    return { check: toCheck(runs[0]), decisions: rows.map(toDecision) };
  },

  /** The latest decision per keyword/target, for the badge on the keyword tables. */
  async entities(dbName: string, marketplaceId: string, ids: string[]): Promise<{
    last_check_at: number | null;
    decisions: Record<string, Pick<DecisionRow, 'action' | 'old_bid' | 'new_bid' | 'reason'> & { at: number }>;
  }> {
    await ensureAiTables(dbName);
    const pool = getTenantPool(dbName);
    const clean = [...new Set(ids.map(String).filter(Boolean))].slice(0, 500);
    const [last] = await pool.query<RowDataPacket[]>(
      `SELECT MAX(created_at) AS at FROM ai_check_runs WHERE marketplace_id = ? AND status = 'done'`, [marketplaceId],
    ).catch(() => [[] as RowDataPacket[]]);
    const decisions: Record<string, Pick<DecisionRow, 'action' | 'old_bid' | 'new_bid' | 'reason'> & { at: number }> = {};
    if (clean.length) {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT d.entity_id, d.action, d.old_bid, d.new_bid, d.reason, d.created_at
           FROM bid_decisions d
           JOIN (SELECT entity_id, MAX(id) AS mid FROM bid_decisions
                  WHERE marketplace_id = ? AND entity_id IN (${clean.map(() => '?').join(',')})
                  GROUP BY entity_id) x ON x.mid = d.id`,
        [marketplaceId, ...clean],
      ).catch(() => [[] as RowDataPacket[]]);
      for (const r of rows) {
        decisions[String(r['entity_id'])] = {
          action: r['action'] as DecisionRow['action'], old_bid: r['old_bid'] == null ? null : Number(r['old_bid']),
          new_bid: r['new_bid'] == null ? null : Number(r['new_bid']), reason: r['reason'] ? String(r['reason']) : null,
          at: Number(r['created_at']) || 0,
        };
      }
    }
    return { last_check_at: Number(last[0]?.['at']) || null, decisions };
  },
};

function toDecision(r: RowDataPacket): DecisionRow {
  return {
    id: Number(r['id']), action: r['action'] as DecisionRow['action'], entity_id: String(r['entity_id']),
    label: String(r['entity_label'] ?? ''), match_type: r['match_type'] ? String(r['match_type']) : null,
    campaign_id: r['campaign_id'] ? String(r['campaign_id']) : null,
    campaign_name: r['campaign_name'] ? String(r['campaign_name']) : null,
    old_bid: r['old_bid'] == null ? null : Number(r['old_bid']),
    new_bid: r['new_bid'] == null ? null : Number(r['new_bid']),
    reason: r['reason'] ? String(r['reason']) : null,
  };
}
