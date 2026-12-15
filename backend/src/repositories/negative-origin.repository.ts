/**
 * negative-origin.repository.ts — the reads behind "Added by" on the Manage negatives page
 * (utils/negative-origin.util.ts). Only ever for the rows of one page (at most a few hundred
 * Amazon ids), never the whole list. Every read fails open to "no record".
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { movedPairSql, negateLogSql } from '../utils/harvest-log.util.js';
import type { NegateLogRow, NegativeCreatedEvent } from '../utils/negative-origin.util.js';

const marks = (n: number): string => Array(n).fill('?').join(',');

/** Key of one negative: History entity type + Amazon id. */
export const negativeKey = (entityType: string, amazonId: string): string => `${entityType}|${amazonId}`;

export const negativeOriginRepository = {
  /** The History row that created each negative (the newest one when there are several). */
  async createdEvents(
    dbName: string,
    marketplaceId: string,
    items: Array<{ entity_type: string; entity_id: string }>,
  ): Promise<Map<string, NegativeCreatedEvent>> {
    const out = new Map<string, NegativeCreatedEvent>();
    const ids = [...new Set(items.map((i) => i.entity_id).filter(Boolean))];
    if (!ids.length) return out;
    const types = [...new Set(items.map((i) => i.entity_type))];
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT id, entity_type, entity_id, entity_label, source, source_id, source_name, created_at
         FROM change_events
        WHERE entity_type IN (${marks(types.length)}) AND entity_id IN (${marks(ids.length)})
          AND field = 'created' AND marketplace_id = ?
        ORDER BY created_at DESC, id DESC`,
      [...types, ...ids, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    for (const r of rows as RowDataPacket[]) {
      const key = negativeKey(String(r['entity_type']), String(r['entity_id']));
      if (out.has(key)) continue;
      out.set(key, {
        id: Number(r['id']),
        entity_type: String(r['entity_type']),
        entity_id: String(r['entity_id']),
        entity_label: r['entity_label'] == null ? null : String(r['entity_label']),
        source: String(r['source']),
        source_id: r['source_id'] == null ? null : Number(r['source_id']),
        source_name: r['source_name'] == null ? null : String(r['source_name']),
        created_at: Number(r['created_at']),
      });
    }
    return out;
  },

  /**
   * The harvest "Negate ..." log rows of these History rows' rules, around their times. The
   * matching (same term, closest time) is triggerFor's; this only narrows the read, by the
   * (marketplace, rule, created_at) indexes.
   */
  async negateLogs(dbName: string, marketplaceId: string, events: NegativeCreatedEvent[]): Promise<NegateLogRow[]> {
    const ruled = events.filter((e) => e.source_id != null && (e.source === 'rule' || e.source === 'harvest'));
    if (!ruled.length) return [];
    const rules = [...new Set(ruled.map((e) => Number(e.source_id)))];
    const terms = [...new Set(ruled.map((e) => String(e.entity_label ?? '').trim()).filter(Boolean))];
    if (!terms.length) return [];
    const times = ruled.map((e) => e.created_at);
    const pad = 600;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT master_rule_id, rule_id, keyword_text, display_change_text, campaign_name, created_at
         FROM adv_applied_rule_logs
        WHERE marketplace_id = ?
          AND (master_rule_id IN (${marks(rules.length)}) OR rule_id IN (${marks(rules.length)}))
          AND created_at BETWEEN ? AND ?
          AND keyword_text IN (${marks(terms.length)})
          AND ${negateLogSql()}`,
      [marketplaceId, ...rules, ...rules, (Math.min(...times) - pad) * 1000, (Math.max(...times) + pad) * 1000, ...terms],
    ).catch(() => [[] as RowDataPacket[], null] as const);
    return (rows as RowDataPacket[]).map((r) => ({
      master_rule_id: r['master_rule_id'] == null ? null : Number(r['master_rule_id']),
      rule_id: r['rule_id'] == null ? null : Number(r['rule_id']),
      keyword_text: r['keyword_text'] == null ? null : String(r['keyword_text']),
      display_change_text: r['display_change_text'] == null ? null : String(r['display_change_text']),
      campaign_name: r['campaign_name'] == null ? null : String(r['campaign_name']),
      created_at: Number(r['created_at']),
    }));
  },

  /** For blocks that were MOVES (harvest-log.util movedPairSql): the manual campaign the term went to. */
  async movedTo(dbName: string, eventIds: number[]): Promise<Map<number, { campaign_name: string | null }>> {
    const out = new Map<number, { campaign_name: string | null }>();
    const ids = [...new Set(eventIds)];
    if (!ids.length) return out;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT a.id, MAX(mv.campaign_name) AS campaign_name
         FROM change_events a
         JOIN change_events mv ON ${movedPairSql('a', 'mv')}
        WHERE a.id IN (${marks(ids.length)})
        GROUP BY a.id`,
      ids,
    ).catch(() => [[] as RowDataPacket[], null] as const);
    for (const r of rows as RowDataPacket[]) {
      out.set(Number(r['id']), { campaign_name: r['campaign_name'] == null ? null : String(r['campaign_name']) });
    }
    return out;
  },
};
