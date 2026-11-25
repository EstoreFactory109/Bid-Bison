/**
 * ai-impact.service.ts
 *
 * The honest answer to "did the AI's bid changes help?": every AI bid change whose 14 days
 * after are complete, against keywords in the same campaigns that the AI did not touch over
 * the same days (utils/ai-impact.util.ts). The comparison group is the holdout
 * (utils/ai-holdout.util.ts) once it has enough clicks; before that, the other untouched
 * keywords of those campaigns, which is a weaker comparison and is labelled so.
 *
 * Read-only, cached for 6 hours per account and marketplace.
 */

import type { Pool, RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import { holdoutPct } from '../utils/ai-holdout.util.js';
import {
  IMPACT_WINDOW_DAYS, ZERO, addWindows, diffInDiff, effectVerdict, enoughData, isMature, moveOf,
  type Effect, type GroupMove, type ImpactVerdict, type Windows,
} from '../utils/ai-impact.util.js';
import { addDaysYmd } from './ai-check.service.js';
import { TARGETING_REPORT } from '../utils/targeting-report.util.js';

type AdTypeKey = 'SP' | 'SB' | 'SD';
const AD_TYPES: Array<{ key: AdTypeKey; name: string; table: string; id: string; sales: string; orders: string }> = [
  { key: 'SP', name: 'SPONSORED_PRODUCTS', ...TARGETING_REPORT.SP },
  { key: 'SB', name: 'SPONSORED_BRANDS', ...TARGETING_REPORT.SB },
  { key: 'SD', name: 'SPONSORED_DISPLAY', ...TARGETING_REPORT.SD },
];

/** How far back changes are measured. */
export const IMPACT_LOOKBACK_DAYS = 120;
const CACHE_MS = 6 * 3600_000;

export interface DirectionImpact {
  changes: number;
  keywords: number;
  ai: GroupMove;
  comparison: GroupMove;
  effect: Effect;
  verdict: ImpactVerdict;
}

export interface Impact {
  window_days: number;
  data_through: string | null;
  /** holdout = the fixed comparison group; untouched = other keywords the AI left alone (weaker); none = nothing to compare yet. */
  comparison: 'holdout' | 'untouched' | 'none';
  holdout_pct: number;
  /** The seller switched the comparison group off: the AI's effect is not measured on this account. */
  not_measured?: boolean;
  lowered: DirectionImpact | null;
  raised: DirectionImpact | null;
  note: string;
}

interface Change { id: string; campaignId: string; date: string; direction: 'lower' | 'raise' }

const cache = new Map<string, { at: number; value: Impact }>();

async function newestDay(pool: Pool, table: string, marketplaceId: string): Promise<string | null> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT DATE_FORMAT(MAX(report_date), '%Y-%m-%d') AS d FROM ${table} WHERE marketplace_id = ?`, [marketplaceId],
  ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
  return rows[0]?.['d'] ? String(rows[0]['d']) : null;
}

/**
 * Every successful AI bid change in the lookback, per ad type. A keyword changed again inside
 * a change's after window is left out of that change (two changes cannot be told apart).
 */
async function loadChanges(pool: Pool, marketplaceId: string, adTypeName: string, aiIds: number[], since: string): Promise<{ all: Change[]; touched: Map<string, string[]> }> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, campaign_id, old_bid, new_bid, DATE_FORMAT(date, '%Y-%m-%d') AS d
       FROM adv_applied_rule_logs
      WHERE marketplace_id = ? AND status = 'success' AND rule_type = 'bid' AND advertising_type = ?
        AND master_rule_id IN (${aiIds.map(() => '?').join(',')})
        AND date >= ? AND keyword_id IS NOT NULL AND keyword_id <> ''
      ORDER BY date ASC, id ASC`,
    [marketplaceId, adTypeName, ...aiIds, since],
  );
  const touched = new Map<string, string[]>();
  const first = new Map<string, Change>();
  for (const r of rows) {
    const oldBid = Number(r['old_bid']);
    const newBid = Number(r['new_bid']);
    if (!Number.isFinite(oldBid) || !Number.isFinite(newBid) || oldBid === newBid) continue;
    const id = String(r['keyword_id']);
    const date = String(r['d']);
    touched.set(id, [...(touched.get(id) ?? []), date]);
    const key = `${id}|${date}`;
    if (!first.has(key)) first.set(key, { id, campaignId: String(r['campaign_id'] ?? ''), date, direction: newBid > oldBid ? 'raise' : 'lower' });
  }
  const all = [...first.values()].filter((c) => {
    const end = addDaysYmd(c.date, IMPACT_WINDOW_DAYS);
    return !(touched.get(c.id) ?? []).some((d) => d > c.date && d <= end);
  });
  return { all, touched };
}

/** Per-keyword before/after sums for every keyword of the given campaigns around one change date. */
async function windowsByKeyword(
  pool: Pool, t: typeof AD_TYPES[number], marketplaceId: string, campaignIds: string[], date: string,
): Promise<Map<string, Windows>> {
  const from = addDaysYmd(date, -IMPACT_WINDOW_DAYS);
  const to = addDaysYmd(date, IMPACT_WINDOW_DAYS);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT ${t.id} AS id,
            SUM(CASE WHEN report_date < ? THEN clicks ELSE 0 END)      AS b_clicks,
            SUM(CASE WHEN report_date < ? THEN cost ELSE 0 END)        AS b_spend,
            SUM(CASE WHEN report_date < ? THEN ${t.sales} ELSE 0 END)  AS b_sales,
            SUM(CASE WHEN report_date < ? THEN ${t.orders} ELSE 0 END) AS b_orders,
            SUM(CASE WHEN report_date > ? THEN clicks ELSE 0 END)      AS a_clicks,
            SUM(CASE WHEN report_date > ? THEN cost ELSE 0 END)        AS a_spend,
            SUM(CASE WHEN report_date > ? THEN ${t.sales} ELSE 0 END)  AS a_sales,
            SUM(CASE WHEN report_date > ? THEN ${t.orders} ELSE 0 END) AS a_orders
       FROM ${t.table}
      WHERE marketplace_id = ? AND campaign_id IN (${campaignIds.map(() => '?').join(',')})
        AND report_date BETWEEN ? AND ? AND ${t.id} IS NOT NULL AND ${t.id} <> ''
      GROUP BY ${t.id}`,
    [date, date, date, date, date, date, date, date, marketplaceId, ...campaignIds, from, to],
  );
  const out = new Map<string, Windows>();
  for (const r of rows) {
    out.set(String(r['id']), {
      before: { clicks: Number(r['b_clicks']) || 0, spend: Number(r['b_spend']) || 0, sales: Number(r['b_sales']) || 0, orders: Number(r['b_orders']) || 0 },
      after: { clicks: Number(r['a_clicks']) || 0, spend: Number(r['a_spend']) || 0, sales: Number(r['a_sales']) || 0, orders: Number(r['a_orders']) || 0 },
    });
  }
  return out;
}

const EMPTY: Windows = { before: ZERO, after: ZERO };

interface Acc {
  /** Every mature AI change, against the untouched keywords of the same campaigns. */
  treated: Windows; untouched: Windows; changes: number; keywords: Set<string>;
  /** Changes since the comparison group began, against the group's would-be changes. */
  treatedHo: Windows; holdout: Windows; changesHo: number; holdoutDecisions: number;
}
const newAcc = (): Acc => ({
  treated: EMPTY, untouched: EMPTY, changes: 0, keywords: new Set(),
  treatedHo: EMPTY, holdout: EMPTY, changesHo: 0, holdoutDecisions: 0,
});

/** First would-be change per comparison-group keyword and day (bid_decisions, action holdout). */
async function loadHoldoutDecisions(pool: Pool, marketplaceId: string, adType: AdTypeKey, since: string): Promise<Change[]> {
  const sinceSec = Math.floor(Date.parse(`${since}T00:00:00Z`) / 1000);
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT entity_id, campaign_id, old_bid, new_bid, created_at FROM bid_decisions
      WHERE marketplace_id = ? AND ad_type = ? AND action = 'holdout' AND created_at >= ?
      ORDER BY id ASC`,
    [marketplaceId, adType, sinceSec],
  ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
  const dates = new Map<string, string[]>();
  const first = new Map<string, Change>();
  for (const r of rows) {
    const id = String(r['entity_id'] ?? '');
    if (!id) continue;
    const date = new Date(Number(r['created_at']) * 1000).toISOString().slice(0, 10);
    dates.set(id, [...(dates.get(id) ?? []), date]);
    const key = `${id}|${date}`;
    if (!first.has(key)) {
      first.set(key, { id, campaignId: String(r['campaign_id'] ?? ''), date, direction: Number(r['new_bid']) > Number(r['old_bid']) ? 'raise' : 'lower' });
    }
  }
  // Mirrors loadChanges: a keyword decided on again inside the window is left out.
  return [...first.values()].filter((c) => {
    const end = addDaysYmd(c.date, IMPACT_WINDOW_DAYS);
    return !(dates.get(c.id) ?? []).some((d) => d > c.date && d <= end);
  });
}

export const aiImpactService = {
  /** Drops the cached measurement (the comparison group was switched on or off). */
  forget(dbName: string, marketplaceId: string): void {
    cache.delete(`${dbName}|${marketplaceId}`);
  },

  async impact(dbName: string, marketplaceId: string, opts: { fresh?: boolean } = {}): Promise<Impact> {
    const key = `${dbName}|${marketplaceId}`;
    const hit = cache.get(key);
    if (!opts.fresh && hit && Date.now() - hit.at < CACHE_MS) return hit.value;

    const pool = getTenantPool(dbName);
    const pct = holdoutPct();
    const result: Impact = {
      window_days: IMPACT_WINDOW_DAYS, data_through: null, comparison: 'none', holdout_pct: pct,
      lowered: null, raised: null, note: 'No AI bid change has 14 full days of results yet.',
    };

    const [cfg] = await pool.query<RowDataPacket[]>(
      'SELECT holdout_off FROM ai_settings WHERE marketplace_id = ?', [marketplaceId],
    ).catch(() => [[] as RowDataPacket[]] as unknown as [RowDataPacket[]]);
    if (Number(cfg[0]?.['holdout_off']) === 1) {
      const off: Impact = {
        ...result, holdout_pct: 0, not_measured: true,
        note: 'Not measured: the comparison group is switched off for this account. See the before and after figures instead.',
      };
      cache.set(key, { at: Date.now(), value: off });
      return off;
    }

    try {
      const [masters] = await pool.query<RowDataPacket[]>(
        `SELECT id FROM master_rule_data WHERE marketplace_id = ? AND rule_mode = 'AI_STRATEGY'`, [marketplaceId],
      );
      const aiIds = masters.map((r) => Number(r['id'])).filter((n) => n > 0);
      const acc = { lower: newAcc(), raise: newAcc() };
      let newest: string | null = null;

      if (aiIds.length) {
        for (const t of AD_TYPES) {
          const through = await newestDay(pool, t.table, marketplaceId);
          if (!through) continue;
          if (!newest || through > newest) newest = through;
          const since = addDaysYmd(through, -IMPACT_LOOKBACK_DAYS);
          const { all, touched } = await loadChanges(pool, marketplaceId, t.name, aiIds, since);
          const held = (await loadHoldoutDecisions(pool, marketplaceId, t.key, since)).filter((c) => isMature(c.date, through));
          const heldStart = held.reduce<string | null>((m, c) => (m == null || c.date < m ? c.date : m), null);
          const byDate = new Map<string, { made: Change[]; held: Change[] }>();
          const slot = (d: string) => {
            let x = byDate.get(d);
            if (!x) { x = { made: [], held: [] }; byDate.set(d, x); }
            return x;
          };
          for (const c of all) if (isMature(c.date, through)) slot(c.date).made.push(c);
          for (const c of held) slot(c.date).held.push(c);

          for (const [date, group] of byDate) {
            const campaigns = [...new Set([...group.made, ...group.held].map((c) => c.campaignId).filter(Boolean))];
            if (!campaigns.length) continue;
            const stats = await windowsByKeyword(pool, t, marketplaceId, campaigns, date);
            const from = addDaysYmd(date, -IMPACT_WINDOW_DAYS);
            const to = addDaysYmd(date, IMPACT_WINDOW_DAYS);
            const heldIds = new Set(group.held.map((c) => c.id));
            // Untouched: changed by the AI on no day of either window, and not a would-be change.
            let untouched = EMPTY;
            for (const [id, w] of stats) {
              if (heldIds.has(id) || (touched.get(id) ?? []).some((d) => d >= from && d <= to)) continue;
              untouched = addWindows(untouched, w);
            }
            for (const dir of ['lower', 'raise'] as const) {
              const a = acc[dir];
              const mine = group.made.filter((c) => c.direction === dir);
              const theirs = group.held.filter((c) => c.direction === dir);
              let made = EMPTY;
              for (const c of mine) {
                const w = stats.get(c.id);
                if (w) made = addWindows(made, w);
                a.keywords.add(c.id);
              }
              if (mine.length) {
                a.treated = addWindows(a.treated, made);
                a.untouched = addWindows(a.untouched, untouched);
                a.changes += mine.length;
              }
              if (heldStart && date >= heldStart) {
                if (mine.length) { a.treatedHo = addWindows(a.treatedHo, made); a.changesHo += mine.length; }
                for (const c of theirs) {
                  const w = stats.get(c.id);
                  if (w) a.holdout = addWindows(a.holdout, w);
                  a.holdoutDecisions++;
                }
              }
            }
          }
        }
      }
      result.data_through = newest;

      // The comparison group's would-be changes are the exact comparison (same rules, same kind of
      // keyword, picked at random). They are used once they carry enough clicks for every
      // direction with changes; until then the untouched keywords, labelled as the weaker one.
      const used = (['lower', 'raise'] as const).filter((d) => acc[d].changes > 0);
      const holdoutReady = used.length > 0
        && used.every((d) => acc[d].changesHo > 0 && acc[d].holdoutDecisions > 0 && enoughData(acc[d].treatedHo, acc[d].holdout));
      result.comparison = !used.length ? 'none' : holdoutReady ? 'holdout' : 'untouched';
      if (result.comparison === 'holdout') {
        result.note = 'Compared with keywords the AI would have changed in the same way but left alone on purpose '
          + `(a random ${pct}% comparison group), over the same days. Season and other changes affect both groups alike.`;
      } else if (result.comparison === 'untouched') {
        result.note = 'Compared with the other keywords in the same campaigns that the AI did not change over the same days. '
          + 'Those were often left alone because they were already doing well, so this comparison is weaker; it is replaced by '
          + 'the comparison group once that has enough clicks. Other things can still move ACoS.';
      }
      for (const d of used) {
        const a = acc[d];
        const exact = result.comparison === 'holdout';
        const treated = exact ? a.treatedHo : a.treated;
        const control = exact ? a.holdout : a.untouched;
        const effect = diffInDiff(treated, control);
        const out: DirectionImpact = {
          changes: exact ? a.changesHo : a.changes,
          keywords: a.keywords.size,
          ai: moveOf(treated),
          comparison: moveOf(control),
          effect,
          verdict: effectVerdict(d, effect, enoughData(treated, control)),
        };
        if (d === 'lower') result.lowered = out; else result.raised = out;
      }
    } catch (err) {
      logger.warn(`ai-impact: could not measure ${dbName}/${marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
    }

    cache.set(key, { at: Date.now(), value: result });
    return result;
  },
};
