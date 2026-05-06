import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { buildHavingClause, parseMetricFilters } from '../utils/advertising-filter.util.js';
import type { CampaignListQuery, AdGroupListQuery, AllCampaignsQuery } from '../types/advertising.types.js';

const CAMPAIGN_ORDER_COLS = new Set([
  'id', 'campaign_name', 'ad_type', 'state', 'budget_amount',
  'budget_type', 'start_date', 'end_date', 'created_at', 'updated_at',
]);

export const advertisingRepository = {

  async listCampaigns(
    dbName: string,
    q: CampaignListQuery,
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = ['marketplace_id = ?'];
    const params: unknown[] = [q.marketplace_id];

    if (q.campaign_name) { conds.push('campaign_name LIKE ?'); params.push(`%${q.campaign_name}%`); }
    if (q.ad_type)        { conds.push('ad_type = ?');         params.push(q.ad_type); }
    if (q.targeting_settings) { conds.push('targeting_settings = ?'); params.push(q.targeting_settings); }
    if (q.state)          { conds.push('state = ?');           params.push(q.state); }
    if (q.portfolio_id)   { conds.push('portfolio_id LIKE ?'); params.push(`%${q.portfolio_id}%`); }

    const where = `WHERE ${conds.join(' AND ')}`;
    const col = q.order_column && CAMPAIGN_ORDER_COLS.has(q.order_column) ? q.order_column : 'id';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) as total FROM all_campaign_list ${where}`, params,
    );
    const total = Number((countRows[0] as Record<string, unknown>)['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, ad_type, campaign_id, portfolio_id, campaign_name, start_date, end_date,
              state, delivery_status, bid_strategy, budget_type, budget_amount, budget_currency,
              targeting_settings, marketplace, marketplace_id, profile_id, status
       FROM all_campaign_list
       ${where} ORDER BY ${col} ${dir} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    return { rows, total };
  },

  async listAllCampaigns(dbName: string, q: AllCampaignsQuery): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id)  { conds.push('marketplace_id = ?');     params.push(q.marketplace_id); }
    if (q.state)           { conds.push('state = ?');              params.push(q.state); }
    if (q.targeting_type)  { conds.push('targeting_settings = ?'); params.push(q.targeting_type); }
    if (q.campaign_type) {
      const types = q.campaign_type.split(',').map(s => s.trim()).filter(Boolean);
      if (types.length) {
        conds.push(`ad_type IN (${types.map(() => '?').join(',')})`);
        params.push(...types);
      }
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, ad_type as campaign_type, state, campaign_id, campaign_name
       FROM all_campaign_list ${where}`,
      params,
    );
    return rows;
  },

  async getPortfolioCampaignMetrics(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
  ): Promise<{
    campaigns: RowDataPacket[];
    sp: RowDataPacket[];
    sb: RowDataPacket[];
    sd: RowDataPacket[];
  }> {
    const pool = getTenantPool(dbName);

    const [campaigns] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, portfolio_id, ad_type, campaign_name
       FROM all_campaign_list
       WHERE marketplace_id = ? AND portfolio_id IS NOT NULL
       GROUP BY campaign_id, portfolio_id`,
      [marketplaceId],
    );

    const reportParams = [startDate, endDate, marketplaceId];

    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales14d),0),2) as sales14d
       FROM sp_targeting_report
       WHERE report_date >= ? AND report_date <= ? AND marketplace_id = ?
       GROUP BY campaign_id`,
      reportParams,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales),0),2) as sales14d
       FROM sb_campaigns_report
       WHERE report_date >= ? AND report_date <= ? AND marketplace_id = ?
       GROUP BY campaign_id`,
      reportParams,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales),0),2) as sales14d
       FROM sd_campaigns_report
       WHERE report_date >= ? AND report_date <= ? AND marketplace_id = ?
       GROUP BY campaign_id`,
      reportParams,
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      campaigns: campaigns as RowDataPacket[],
      sp: sp as RowDataPacket[],
      sb: sb as RowDataPacket[],
      sd: sd as RowDataPacket[],
    };
  },

  async listAdGroups(
    dbName: string,
    q: AdGroupListQuery,
  ): Promise<{ sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }> {
    const pool = getTenantPool(dbName);
    const metricFilters = parseMetricFilters(q.metric_filter);

    const baseConds: string[] = [];
    const baseParams: unknown[] = [];

    if (q.start_date && q.end_date) {
      baseConds.push('report_date BETWEEN ? AND ?');
      baseParams.push(q.start_date, q.end_date);
    }
    if (q.marketplace_id) { baseConds.push('marketplace_id = ?'); baseParams.push(q.marketplace_id); }
    if (q.campaign_id)    { baseConds.push('campaign_id = ?');    baseParams.push(q.campaign_id); }
    if (q.campaign_name)  { baseConds.push('campaign_name LIKE ?'); baseParams.push(`%${q.campaign_name}%`); }

    const baseWhere = baseConds.length ? `WHERE ${baseConds.join(' AND ')}` : '';

    const { clause: spHaving, params: spHavingParams } = buildHavingClause(metricFilters, 'sp');
    const { clause: sbHaving, params: sbHavingParams } = buildHavingClause(metricFilters, 'sb_sd');

    // SP ad groups — sp_targeting_report (sales7d, purchases7d)
    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_name, campaign_status, ad_group_name, ad_group_id,
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales14d),0),2) as sales14d,
              ROUND(IFNULL(SUM(sales7d),0),2) as sales7d,
              ROUND(IFNULL(SUM(purchases14d),0),2) as purchases14d,
              ROUND(IFNULL(SUM(purchases7d),0),2) as purchases7d,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) as ACoS,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2) as RoAS,
              ROUND(IFNULL((SUM(sales7d)/NULLIF(SUM(cost),0))*100,0),2) as RoAS_per,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) as CPC,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) as CTR,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(impressions),0))*1000,0),2) as CPM,
              ROUND(IFNULL((SUM(sales7d)/NULLIF(SUM(impressions),0))*1000,0),2) as SPM,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(clicks),0),0),2) as SPC,
              ROUND(IFNULL(SUM(purchases7d)/NULLIF(SUM(clicks),0),0),2) as CVR
       FROM sp_targeting_report
       ${baseWhere} GROUP BY ad_group_id ${spHaving}`,
      [...baseParams, ...spHavingParams],
    ).catch(() => [[] as RowDataPacket[], null]);

    // SB ad groups — sb_ad_group_report (sales, purchases columns)
    const sbConds = [...baseConds];
    const sbParams = [...baseParams];
    if (q.ad_group_name) { sbConds.push('ad_group_name LIKE ?'); sbParams.push(`%${q.ad_group_name}%`); }
    const sbWhere = sbConds.length ? `WHERE ${sbConds.join(' AND ')}` : '';

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_name, campaign_status, ad_group_name, ad_group_id,
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales),0),2) as sales14d,
              0 as sales7d,
              ROUND(IFNULL(SUM(purchases),0),2) as purchases14d,
              0 as purchases7d,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) as ACoS,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2) as RoAS,
              ROUND(IFNULL((SUM(sales)/NULLIF(SUM(cost),0))*100,0),2) as RoAS_per,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) as CPC,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) as CTR,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(impressions),0))*1000,0),2) as CPM,
              ROUND(IFNULL((SUM(sales)/NULLIF(SUM(impressions),0))*1000,0),2) as SPM,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(clicks),0),0),2) as SPC,
              ROUND(IFNULL(SUM(purchases)/NULLIF(SUM(clicks),0),0),2) as CVR
       FROM sb_ad_group_report
       ${sbWhere} GROUP BY ad_group_id ${sbHaving}`,
      [...sbParams, ...sbHavingParams],
    ).catch(() => [[] as RowDataPacket[], null]);

    // SD ad groups — sd_ad_group_report (sales, purchases, no campaign_status)
    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_name, NULL as campaign_status, ad_group_name, ad_group_id,
              IFNULL(SUM(impressions),0) as impressions,
              IFNULL(SUM(clicks),0) as clicks,
              ROUND(IFNULL(SUM(cost),0),2) as spend,
              ROUND(IFNULL(SUM(sales),0),2) as sales14d,
              0 as sales7d,
              ROUND(IFNULL(SUM(purchases),0),2) as purchases14d,
              0 as purchases7d,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) as ACoS,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2) as RoAS,
              ROUND(IFNULL((SUM(sales)/NULLIF(SUM(cost),0))*100,0),2) as RoAS_per,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) as CPC,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) as CTR,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(impressions),0))*1000,0),2) as CPM,
              ROUND(IFNULL((SUM(sales)/NULLIF(SUM(impressions),0))*1000,0),2) as SPM,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(clicks),0),0),2) as SPC,
              ROUND(IFNULL(SUM(purchases)/NULLIF(SUM(clicks),0),0),2) as CVR
       FROM sd_ad_group_report
       ${baseWhere} GROUP BY ad_group_id ${sbHaving}`,
      [...baseParams, ...sbHavingParams],
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      sp: (sp as RowDataPacket[]).map(r => ({ ...r, campaign_type: 'SPONSORED_PRODUCTS' })),
      sb: (sb as RowDataPacket[]).map(r => ({ ...r, campaign_type: 'SPONSORED_BRANDS' })),
      sd: (sd as RowDataPacket[]).map(r => ({ ...r, campaign_type: 'SPONSORED_DISPLAY' })),
    };
  },

  async listAdCredentials(dbName: string): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT marketplace, marketplace_id, credential_details
       FROM user_credentials
       WHERE status = 1 AND credential_type = 'Advertising-API'`,
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },
};
