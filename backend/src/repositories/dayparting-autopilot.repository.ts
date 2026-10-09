import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import type { PlanEvidence } from '../utils/dayparting-profile.util.js';

export type DaypartingPlanStatus =
  'pending' | 'staged' | 'applied' | 'discarded' | 'reverted' | 'superseded' | 'failed';

export interface DaypartingPlanCampaign {
  campaignId: string;
  campaignName: string;
  preset: string;
  reason: string;
  grid: number[][];
  previousGrid: number[][] | null;
  stats: { clicks: number; cost: number; sales: number; acos: number | null; pooled: boolean };
  /** Absent on plans made before evidence was recorded. */
  evidence?: PlanEvidence;
}

export interface DaypartingPlanRow {
  id: number;
  marketplace_id: string;
  status: DaypartingPlanStatus;
  source: string | null;
  trigger: string | null;
  plan: { campaigns: DaypartingPlanCampaign[] } | null;
  rejections: Array<{ code: string; campaignId?: string; detail: string }>;
  schedule_ids: number[];
  model: string | null;
  input_tokens: number | null;
  output_tokens: number | null;
  error: string | null;
  created_at: number | null;
  staged_at: number | null;
  applied_at: number | null;
}

function json<T>(raw: unknown, fb: T): T {
  if (raw == null) return fb;
  try { return JSON.parse(String(raw)) as T; } catch { return fb; }
}

function toRow(r: RowDataPacket): DaypartingPlanRow {
  return {
    id: Number(r['id']),
    marketplace_id: String(r['marketplace_id']),
    status: String(r['status']) as DaypartingPlanStatus,
    source: r['source'] == null ? null : String(r['source']),
    trigger: r['trigger'] == null ? null : String(r['trigger']),
    plan: json(r['plan'], null),
    rejections: json(r['rejections'], []),
    schedule_ids: json<unknown[]>(r['schedule_ids'], []).map(Number).filter(Number.isFinite),
    model: r['model'] == null ? null : String(r['model']),
    input_tokens: r['input_tokens'] == null ? null : Number(r['input_tokens']),
    output_tokens: r['output_tokens'] == null ? null : Number(r['output_tokens']),
    error: r['error'] == null ? null : String(r['error']),
    created_at: r['created_at'] == null ? null : Number(r['created_at']),
    staged_at: r['staged_at'] == null ? null : Number(r['staged_at']),
    applied_at: r['applied_at'] == null ? null : Number(r['applied_at']),
  };
}

const nowSec = () => Math.floor(Date.now() / 1000);

export const daypartingAutopilotRepository = {
  async insertPlan(dbName: string, row: {
    marketplace_id: string; status: DaypartingPlanStatus; source: string; trigger: string;
    plan: { campaigns: DaypartingPlanCampaign[] }; rejections: unknown[];
    model: string | null; input_tokens: number | null; output_tokens: number | null; error: string | null;
  }): Promise<number> {
    const [res] = await getTenantPool(dbName).query<ResultSetHeader>(
      `INSERT INTO dayparting_autopilot_plans
         (marketplace_id, status, source, \`trigger\`, plan, rejections, model, input_tokens, output_tokens, error, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [row.marketplace_id, row.status, row.source, row.trigger, JSON.stringify(row.plan),
       JSON.stringify(row.rejections), row.model, row.input_tokens, row.output_tokens, row.error, nowSec()],
    );
    return res.insertId;
  },

  async update(dbName: string, id: number, patch: {
    status?: DaypartingPlanStatus; schedule_ids?: number[]; error?: string | null;
    staged_at?: number; applied_at?: number;
  }): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];
    if (patch.status !== undefined)       { sets.push('status = ?');       params.push(patch.status); }
    if (patch.schedule_ids !== undefined) { sets.push('schedule_ids = ?'); params.push(JSON.stringify(patch.schedule_ids)); }
    if (patch.error !== undefined)        { sets.push('error = ?');        params.push(patch.error); }
    if (patch.staged_at !== undefined)    { sets.push('staged_at = ?');    params.push(patch.staged_at); }
    if (patch.applied_at !== undefined)   { sets.push('applied_at = ?');   params.push(patch.applied_at); }
    if (!sets.length) return;
    await getTenantPool(dbName).query(`UPDATE dayparting_autopilot_plans SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
  },

  async getById(dbName: string, id: number): Promise<DaypartingPlanRow | null> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT * FROM dayparting_autopilot_plans WHERE id = ?`, [id],
    );
    return rows[0] ? toRow(rows[0]) : null;
  },

  async list(dbName: string, marketplaceId: string | null, limit: number, offset: number): Promise<{ rows: DaypartingPlanRow[]; total: number }> {
    const pool = getTenantPool(dbName);
    const where = marketplaceId ? 'WHERE marketplace_id = ?' : '';
    const params = marketplaceId ? [marketplaceId] : [];
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM dayparting_autopilot_plans ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    const [cnt] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM dayparting_autopilot_plans ${where}`, params,
    );
    return { rows: rows.map(toRow), total: Number(cnt[0]?.['n'] ?? 0) };
  },

  /** Plans in a given state for one marketplace, newest first. */
  async findByStatus(dbName: string, marketplaceId: string, statuses: DaypartingPlanStatus[]): Promise<DaypartingPlanRow[]> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT * FROM dayparting_autopilot_plans
       WHERE marketplace_id = ? AND status IN (?) ORDER BY id DESC`,
      [marketplaceId, statuses],
    );
    return rows.map(toRow);
  },

  async touchLastPlanned(dbName: string, marketplaceId: string): Promise<void> {
    await getTenantPool(dbName).query(
      `UPDATE autopilot_settings SET dayparting_last_planned_at = ?, updated_at = ? WHERE marketplace_id = ?`,
      [nowSec(), nowSec(), marketplaceId],
    );
  },

  /** Every day_parting_data row the autopilot owns in this marketplace. */
  async listOwnedScheduleIds(dbName: string, marketplaceId: string): Promise<number[]> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT id FROM day_parting_data WHERE marketplace_id = ? AND source = 'autopilot'`, [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    return (rows as RowDataPacket[]).map((r) => Number(r['id']));
  },

  /** Campaigns a seller's OWN (manual) schedules cover — the autopilot never touches these. */
  async listManuallyScheduledCampaignIds(dbName: string, marketplaceId: string): Promise<Set<string>> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT DISTINCT c.campaign_id FROM day_parting_campaign c
       JOIN day_parting_data d ON d.id = c.day_parting_id
       WHERE d.marketplace_id = ? AND COALESCE(d.source, 'manual') <> 'autopilot'`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    return new Set((rows as RowDataPacket[]).map((r) => String(r['campaign_id'])));
  },

  async listEnabledSpCampaigns(dbName: string, marketplaceId: string): Promise<Array<{ campaignId: string; campaignName: string }>> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT campaign_id, MAX(campaign_name) AS campaign_name FROM all_campaign_list
       WHERE marketplace_id = ? AND ad_type = 'SPONSORED_PRODUCTS' AND state = 'ENABLED'
       GROUP BY campaign_id`,
      [marketplaceId],
    );
    return rows.map((r) => ({ campaignId: String(r['campaign_id']), campaignName: String(r['campaign_name'] ?? r['campaign_id']) }));
  },

  /** Days of hourly stream data on hand for these campaigns (0 when none). */
  async amsDataDays(dbName: string, campaignIds: string[]): Promise<number> {
    if (!campaignIds.length) return 0;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT TIMESTAMPDIFF(HOUR, MIN(time_window_start), MAX(time_window_start)) AS hours
       FROM ams_sp_traffic_hourly WHERE campaign_id IN (?)`,
      [campaignIds],
    ).catch(() => [[] as RowDataPacket[], null]);
    const hours = Number((rows as RowDataPacket[])[0]?.['hours'] ?? 0);
    return Math.floor(hours / 24);
  },

  /**
   * Hourly totals per campaign over the trailing window. Sales/orders are 7-day attributed —
   * the window Amazon's own SP reporting uses.
   */
  async hourlyByCampaign(dbName: string, campaignIds: string[], days: number): Promise<Map<string, Array<{
    timeWindowStart: string; clicks: number; cost: number; sales: number; orders: number;
  }>>> {
    const out = new Map<string, Array<{ timeWindowStart: string; clicks: number; cost: number; sales: number; orders: number }>>();
    if (!campaignIds.length) return out;
    const pool = getTenantPool(dbName);
    const [traffic] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, DATE_FORMAT(time_window_start, '%Y-%m-%d %H:00:00') AS h,
              SUM(clicks) AS clicks, SUM(cost) AS cost
       FROM ams_sp_traffic_hourly
       WHERE campaign_id IN (?) AND time_window_start >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)
       GROUP BY campaign_id, h`,
      [campaignIds, days],
    );
    const [conv] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, DATE_FORMAT(time_window_start, '%Y-%m-%d %H:00:00') AS h,
              SUM(attributed_sales_7d) AS sales, SUM(attributed_conversions_7d) AS orders
       FROM ams_sp_conversion_hourly
       WHERE campaign_id IN (?) AND time_window_start >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)
       GROUP BY campaign_id, h`,
      [campaignIds, days],
    );
    const key = (c: unknown, h: unknown) => `${String(c)}|${String(h)}`;
    const merged = new Map<string, { campaignId: string; timeWindowStart: string; clicks: number; cost: number; sales: number; orders: number }>();
    for (const r of traffic) {
      merged.set(key(r['campaign_id'], r['h']), {
        campaignId: String(r['campaign_id']), timeWindowStart: String(r['h']),
        clicks: Number(r['clicks'] ?? 0), cost: Number(r['cost'] ?? 0), sales: 0, orders: 0,
      });
    }
    for (const r of conv) {
      const k = key(r['campaign_id'], r['h']);
      const m = merged.get(k) ?? { campaignId: String(r['campaign_id']), timeWindowStart: String(r['h']), clicks: 0, cost: 0, sales: 0, orders: 0 };
      m.sales += Number(r['sales'] ?? 0);
      m.orders += Number(r['orders'] ?? 0);
      merged.set(k, m);
    }
    for (const m of merged.values()) {
      const list = out.get(m.campaignId) ?? [];
      list.push({ timeWindowStart: m.timeWindowStart, clicks: m.clicks, cost: m.cost, sales: m.sales, orders: m.orders });
      out.set(m.campaignId, list);
    }
    return out;
  },

  /** Every SP hour in this marketplace (all campaigns), for the data-health check. */
  async amsHourlyForMarketplace(dbName: string, marketplaceId: string, days: number): Promise<Array<{
    timeWindowStart: string; clicks: number; cost: number; sales: number; orders: number;
  }>> {
    const pool = getTenantPool(dbName);
    const [traffic] = await pool.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(time_window_start, '%Y-%m-%d %H:00:00') AS h, SUM(clicks) AS clicks, SUM(cost) AS cost
       FROM ams_sp_traffic_hourly
       WHERE marketplace_id = ? AND time_window_start >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)
       GROUP BY h`,
      [marketplaceId, days],
    ).catch(() => [[] as RowDataPacket[], null]);
    const [conv] = await pool.query<RowDataPacket[]>(
      `SELECT DATE_FORMAT(time_window_start, '%Y-%m-%d %H:00:00') AS h,
              SUM(attributed_sales_7d) AS sales, SUM(attributed_conversions_7d) AS orders
       FROM ams_sp_conversion_hourly
       WHERE marketplace_id = ? AND time_window_start >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL ? DAY)
       GROUP BY h`,
      [marketplaceId, days],
    ).catch(() => [[] as RowDataPacket[], null]);
    const byHour = new Map<string, { timeWindowStart: string; clicks: number; cost: number; sales: number; orders: number }>();
    for (const r of traffic as RowDataPacket[]) {
      byHour.set(String(r['h']), { timeWindowStart: String(r['h']), clicks: Number(r['clicks'] ?? 0), cost: Number(r['cost'] ?? 0), sales: 0, orders: 0 });
    }
    for (const r of conv as RowDataPacket[]) {
      const h = String(r['h']);
      const m = byHour.get(h) ?? { timeWindowStart: h, clicks: 0, cost: 0, sales: 0, orders: 0 };
      m.sales += Number(r['sales'] ?? 0);
      m.orders += Number(r['orders'] ?? 0);
      byHour.set(h, m);
    }
    return [...byHour.values()];
  },

  /**
   * Amazon's own daily SP totals for the same marketplace — the yardstick for the stream.
   * Deduped per campaign and day first: a re-downloaded report must not count twice.
   */
  async spReportDaily(dbName: string, marketplaceId: string, days: number): Promise<Array<{ date: string; clicks: number; cost: number; sales: number }>> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT d, SUM(clicks) AS clicks, SUM(cost) AS cost, SUM(sales) AS sales FROM (
         SELECT DATE_FORMAT(report_date, '%Y-%m-%d') AS d, campaign_id,
                MAX(clicks) AS clicks, MAX(cost) AS cost, MAX(sales7d) AS sales
         FROM sp_campaigns_report
         WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
         GROUP BY d, campaign_id
       ) x GROUP BY d`,
      [marketplaceId, days + 1],
    ).catch(() => [[] as RowDataPacket[], null]);
    return (rows as RowDataPacket[]).map((r) => ({
      date: String(r['d']), clicks: Number(r['clicks'] ?? 0), cost: Number(r['cost'] ?? 0), sales: Number(r['sales'] ?? 0),
    }));
  },

  /** The most recent plan that actually went live (applied now, or applied then replaced/reverted). */
  async latestAppliedPlan(dbName: string, marketplaceId: string): Promise<DaypartingPlanRow | null> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT * FROM dayparting_autopilot_plans
       WHERE marketplace_id = ? AND applied_at IS NOT NULL ORDER BY applied_at DESC LIMIT 1`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    const r = (rows as RowDataPacket[])[0];
    return r ? toRow(r) : null;
  },

  /** Count of autopilot schedules currently switched on. */
  async countLiveOwnedSchedules(dbName: string, marketplaceId: string): Promise<number> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM day_parting_data WHERE marketplace_id = ? AND source = 'autopilot' AND status = 1`,
      [marketplaceId],
    ).catch(() => [[{ n: 0 }] as RowDataPacket[], null]);
    return Number((rows as RowDataPacket[])[0]?.['n'] ?? 0);
  },

  /** Hours of AMS data on hand for a whole marketplace, and when the newest hour is from. */
  async amsCoverage(dbName: string, marketplaceId: string): Promise<{ days: number; latestHour: string | null; rows24h: number }> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT TIMESTAMPDIFF(HOUR, MIN(time_window_start), MAX(time_window_start)) AS hours,
              DATE_FORMAT(MAX(time_window_start), '%Y-%m-%d %H:00:00') AS latest,
              SUM(time_window_start >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 24 HOUR)) AS rows24h
       FROM ams_sp_traffic_hourly WHERE marketplace_id = ?`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    const r = (rows as RowDataPacket[])[0];
    return {
      days: Math.floor(Number(r?.['hours'] ?? 0) / 24),
      latestHour: r?.['latest'] ? String(r['latest']) : null,
      rows24h: Number(r?.['rows24h'] ?? 0),
    };
  },
};
