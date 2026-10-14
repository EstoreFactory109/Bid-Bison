/**
 * history-activity.service.ts
 *
 * "What Bid Bison has been doing on your account" — the History page's account-activity
 * feed, shown when the selected period has no changes to the seller's ads.
 *
 * Most accounts have no automation running, so their change list is honestly empty. That
 * does not mean nothing happened: the account was connected, its Amazon data is synced
 * every day, strategies were set up, Autopilot kept a diary. All of that is already
 * recorded; this reads it back. Read-only, and every figure comes from a real row.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';

export type ActivityKind = 'connected' | 'disconnected' | 'sync' | 'strategy' | 'rule' | 'autopilot';

export interface ActivityItem {
  at: number;
  kind: ActivityKind;
  title: string;
  detail: string | null;
}

export interface AccountActivity {
  items: ActivityItem[];
  /** False when nothing is managing this marketplace — the page offers to start a strategy. */
  has_active_strategy: boolean;
}

const MAX_ITEMS = 100;

/**
 * Unix seconds from a timestamp column that holds any of the three formats found in tenant
 * tables: Unix seconds, Unix milliseconds, or a YYYYMMDDHHMMSS number (system_event_processes
 * rows written by the pipeline carry the last one).
 */
function unixSql(col: string): string {
  return `(CASE
    WHEN ${col} >= 10000000000000 THEN UNIX_TIMESTAMP(STR_TO_DATE(CAST(${col} AS CHAR), '%Y%m%d%H%i%s'))
    WHEN ${col} >= 1000000000000 THEN FLOOR(${col} / 1000)
    ELSE ${col}
  END)`;
}

const REPORT_LABEL: Record<string, string> = {
  'Advertising Report': 'advertising report',
  'SP API Report': 'sales & inventory report',
  GET_ALL_CAMPAIGN_LIST: 'campaign list update',
};

function plural(n: number, word: string): string {
  return `${n.toLocaleString('en-US')} ${word}${n === 1 ? '' : 's'}`;
}

async function rows(dbName: string, sql: string, params: unknown[]): Promise<RowDataPacket[]> {
  // A tenant missing one of these tables just contributes nothing to the feed.
  const result = await getTenantPool(dbName).query<RowDataPacket[]>(sql, params).catch(() => null);
  return result ? result[0] : [];
}

export const historyActivityService = {
  async list(
    dbName: string,
    q: { marketplaceId: string; since: number | null; until: number | null },
  ): Promise<AccountActivity> {
    const since = q.since ?? 0;
    const until = q.until ?? 4_102_444_800; // 2100-01-01
    const mp = q.marketplaceId;

    const [creds, syncs, masters, diary] = await Promise.all([
      rows(dbName,
        `SELECT credential_type, ${unixSql('created_at')} AS at, ${unixSql('deleted_at')} AS gone
           FROM user_credentials WHERE marketplace_id = ?`, [mp]),
      rows(dbName,
        `SELECT DATE(FROM_UNIXTIME(t)) AS day, MAX(t) AS at, event_type, COUNT(*) AS n
           FROM (SELECT ${unixSql('updated_at')} AS t, event_type
                   FROM system_event_processes
                  WHERE marketplace_id = ? AND event_status = 'DONE') e
          WHERE t BETWEEN ? AND ?
          GROUP BY day, event_type`, [mp, since, until]),
      rows(dbName,
        `SELECT name, rule_mode, rule_status, ${unixSql('created_at')} AS at
           FROM master_rule_data WHERE marketplace_id = ?`, [mp]),
      rows(dbName,
        `SELECT message, ${unixSql('created_at')} AS at FROM autopilot_events
          WHERE marketplace_id = ? ORDER BY id DESC LIMIT ${MAX_ITEMS}`, [mp]),
    ]);

    const items: ActivityItem[] = [];
    const inRange = (t: number) => t >= since && t <= until;

    for (const c of creds) {
      const label = c['credential_type'] === 'SP-API' ? 'Seller Central' : 'Amazon Ads';
      const at = Number(c['at']);
      if (at && inRange(at)) items.push({ at, kind: 'connected', title: `Connected ${label}`, detail: null });
      const gone = Number(c['gone']);
      if (gone && inRange(gone)) items.push({ at: gone, kind: 'disconnected', title: `Disconnected ${label}`, detail: null });
    }

    // One "synced" entry per day, listing what was brought in.
    const byDay = new Map<string, { at: number; parts: string[]; total: number }>();
    for (const s of syncs) {
      const key = String(s['day']);
      const n = Number(s['n']) || 0;
      const e = byDay.get(key) ?? { at: 0, parts: [], total: 0 };
      e.at = Math.max(e.at, Number(s['at']) || 0);
      e.total += n;
      e.parts.push(plural(n, REPORT_LABEL[String(s['event_type'])] ?? 'report'));
      byDay.set(key, e);
    }
    for (const d of byDay.values()) {
      if (d.at) items.push({ at: d.at, kind: 'sync', title: 'Synced your Amazon data', detail: d.parts.join(' · ') });
    }

    let hasActive = false;
    for (const m of masters) {
      const active = String(m['rule_status']).toUpperCase() === 'ACTIVE';
      const strategy = String(m['rule_mode']) === 'AI_STRATEGY';
      if (active) hasActive = true;
      const at = Number(m['at']);
      if (!at || !inRange(at)) continue;
      items.push({
        at,
        kind: strategy ? 'strategy' : 'rule',
        title: strategy ? 'AI Strategy set up' : 'Rule created',
        detail: `${String(m['name'] ?? '')}${active ? '' : ' (paused)'}`.trim() || null,
      });
    }

    for (const e of diary) {
      const at = Number(e['at']);
      if (at && inRange(at) && e['message']) {
        items.push({ at, kind: 'autopilot', title: String(e['message']), detail: null });
      }
    }

    items.sort((a, b) => b.at - a.at);
    return { items: items.slice(0, MAX_ITEMS), has_active_strategy: hasActive };
  },
};
