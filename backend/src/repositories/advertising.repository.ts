import type { RowDataPacket, ResultSetHeader } from 'mysql2/promise';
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

  // ── Wave 4: Dashboard & Analytics ────────────────────────────────────────

  // Raw metrics from SP/SB/SD targeting reports grouped by report_date.
  // Used by performance metrics and daily trend endpoints.
  async getRawMetrics(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
  ): Promise<{ sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }> {
    const pool = getTenantPool(dbName);
    const p = [marketplaceId, startDate, endDate];

    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT report_date,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases7d),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(clicks),0),0),2) AS SPC,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS CTR,
              ROUND(IFNULL((SUM(purchases7d)/NULLIF(SUM(clicks),0))*100,0),2) AS CVR,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2) AS ROAS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS ACoS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS ACoS_percentage,
              ROUND(IFNULL(SUM(sales7d)/100,0),2) AS ad_sales_percentage
       FROM sp_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?
       GROUP BY report_date ORDER BY report_date ASC`,
      p,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT report_date,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(units_sold),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(clicks),0),0),2) AS SPC,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS CTR,
              ROUND(IFNULL((SUM(purchases)/NULLIF(SUM(clicks),0))*100,0),2) AS CVR,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2) AS ROAS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) AS ACoS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) AS ACoS_percentage,
              ROUND(IFNULL(SUM(sales)/100,0),2) AS ad_sales_percentage
       FROM sb_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?
       GROUP BY report_date ORDER BY report_date ASC`,
      p,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT report_date,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(units_sold),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(clicks),0),0),2) AS SPC,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS CTR,
              ROUND(IFNULL((SUM(purchases)/NULLIF(SUM(clicks),0))*100,0),2) AS CVR,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2) AS ROAS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) AS ACoS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) AS ACoS_percentage,
              ROUND(IFNULL(SUM(sales)/100,0),2) AS ad_sales_percentage
       FROM sd_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?
       GROUP BY report_date ORDER BY report_date ASC`,
      p,
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      sp: sp as RowDataPacket[],
      sb: sb as RowDataPacket[],
      sd: sd as RowDataPacket[],
    };
  },

  // Order sales grouped by purchase_date_n, for TACoS calculation.
  async getOrderSales(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    groupByDate: boolean,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const groupClause = groupByDate ? 'GROUP BY purchase_date_n' : '';
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT purchase_date_n AS report_date,
              ROUND(IFNULL(SUM(item_price),0),2) AS sales
       FROM order_report_data
       WHERE marketplace_id=? AND purchase_date_n BETWEEN ? AND ?
       ${groupClause}
       ORDER BY report_date ASC`,
      [marketplaceId, startDate, endDate],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // COUNT DISTINCT enabled campaigns per ad type for active-campaigns card.
  async getActiveCampaignCounts(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
  ): Promise<{ sp: number; sb: number; sbv: number; sd: number; st: number }> {
    const pool = getTenantPool(dbName);
    const p = [marketplaceId, startDate, endDate];

    const spCount = async () => {
      const [r] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT campaign_id) AS cnt FROM sp_targeting_report
         WHERE campaign_status='ENABLED' AND marketplace_id=? AND report_date BETWEEN ? AND ?`, p,
      ).catch(() => [[] as RowDataPacket[], null]);
      return Number((r as RowDataPacket[])[0]?.['cnt'] ?? 0);
    };

    const sbCount = async () => {
      const [r] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT campaign_name) AS cnt FROM sb_targeting_report
         WHERE campaign_status='ENABLED' AND marketplace_id=? AND report_date BETWEEN ? AND ?`, p,
      ).catch(() => [[] as RowDataPacket[], null]);
      return Number((r as RowDataPacket[])[0]?.['cnt'] ?? 0);
    };

    const sbvCount = async () => {
      const [r] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT campaign_name) AS cnt FROM sbv_campaigns_report
         WHERE campaign_status='enabled' AND marketplace_id=? AND report_date BETWEEN ? AND ?`, p,
      ).catch(() => [[] as RowDataPacket[], null]);
      return Number((r as RowDataPacket[])[0]?.['cnt'] ?? 0);
    };

    const sdCount = async () => {
      const [r] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT campaign_name) AS cnt FROM sd_targeting_report
         WHERE ad_keyword_status='ENABLED' AND marketplace_id=? AND report_date BETWEEN ? AND ?`, p,
      ).catch(() => [[] as RowDataPacket[], null]);
      return Number((r as RowDataPacket[])[0]?.['cnt'] ?? 0);
    };

    const stCount = async () => {
      const [r] = await pool.query<RowDataPacket[]>(
        `SELECT COUNT(DISTINCT campaign_name) AS cnt FROM st_targeting_report
         WHERE campaign_status='ENABLED' AND marketplace_id=? AND report_date BETWEEN ? AND ?`, p,
      ).catch(() => [[] as RowDataPacket[], null]);
      return Number((r as RowDataPacket[])[0]?.['cnt'] ?? 0);
    };

    const [sp, sb, sbv, sd, st] = await Promise.all([
      spCount(), sbCount(), sbvCount(), sdCount(), stCount(),
    ]);
    return { sp, sb, sbv, sd, st };
  },

  // SP/SB/ST metrics grouped by match_type (for dashboard card breakdown)
  // and SP/SB/SD/ST grouped by report_date (for graph data).
  async getMatchTypeMetrics(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    matchTypes?: string[],
  ): Promise<{
    spByMatchType: RowDataPacket[];
    sbByMatchType: RowDataPacket[];
    stByMatchType: RowDataPacket[];
    spGraph: RowDataPacket[];
    sbGraph: RowDataPacket[];
    sdGraph: RowDataPacket[];
    stGraph: RowDataPacket[];
  }> {
    const pool = getTenantPool(dbName);

    const mtCond  = matchTypes?.length ? 'AND match_type IN (?)' : '';
    const mtParam = matchTypes?.length ? [matchTypes] : [];
    const dateP   = [marketplaceId, startDate, endDate];

    const matchTypeSELECT_SP = `SELECT match_type,
      ROUND(IFNULL(SUM(cost),0),2) AS spend,
      ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
      ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS ACoS_percentage,
      ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2) AS ROAS`;

    const matchTypeSELECT_SBST = `SELECT match_type,
      ROUND(IFNULL(SUM(cost),0),2) AS spend,
      ROUND(IFNULL(SUM(sales),0),2) AS sales,
      ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) AS ACoS_percentage,
      ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2) AS ROAS`;

    const graphSELECT_SP = `SELECT report_date,
      IFNULL(SUM(impressions),0) AS impressions,
      IFNULL(SUM(clicks),0) AS clicks,
      IFNULL(SUM(purchases7d),0) AS unit_ordered,
      ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
      ROUND(IFNULL(SUM(cost),0),2) AS spend,
      ROUND(IFNULL(SUM(cost)/NULLIF(SUM(purchases7d),0),0),2) AS CPO,
      ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
      ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2) AS ROAS,
      ROUND(IFNULL(SUM(cost)/NULLIF(SUM(sales7d),0),0),2) AS ACoS,
      ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS ACoS_percentage`;

    const graphSELECT_SBSDST = `SELECT report_date,
      IFNULL(SUM(impressions),0) AS impressions,
      IFNULL(SUM(clicks),0) AS clicks,
      IFNULL(SUM(purchases),0) AS unit_ordered,
      ROUND(IFNULL(SUM(sales),0),2) AS sales,
      ROUND(IFNULL(SUM(cost),0),2) AS spend,
      ROUND(IFNULL(SUM(cost)/NULLIF(SUM(purchases),0),0),2) AS CPO,
      ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
      ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2) AS ROAS,
      ROUND(IFNULL(SUM(cost)/NULLIF(SUM(sales),0),0),2) AS ACoS,
      ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) AS ACoS_percentage`;

    const [spByMatchType] = await pool.query<RowDataPacket[]>(
      `${matchTypeSELECT_SP} FROM sp_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}
       GROUP BY match_type`,
      [...dateP, ...mtParam],
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sbByMatchType] = await pool.query<RowDataPacket[]>(
      `${matchTypeSELECT_SBST} FROM sb_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}
       GROUP BY match_type`,
      [...dateP, ...mtParam],
    ).catch(() => [[] as RowDataPacket[], null]);

    const [stByMatchType] = await pool.query<RowDataPacket[]>(
      `${matchTypeSELECT_SBST} FROM st_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}
       GROUP BY match_type`,
      [...dateP, ...mtParam],
    ).catch(() => [[] as RowDataPacket[], null]);

    const [spGraph] = await pool.query<RowDataPacket[]>(
      `${graphSELECT_SP} FROM sp_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}
       GROUP BY report_date ORDER BY report_date DESC`,
      [...dateP, ...mtParam],
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sbGraph] = await pool.query<RowDataPacket[]>(
      `${graphSELECT_SBSDST} FROM sb_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}
       GROUP BY report_date ORDER BY report_date DESC`,
      [...dateP, ...mtParam],
    ).catch(() => [[] as RowDataPacket[], null]);

    // SD has no match_type column — graph data only, no match_type filter
    const [sdGraph] = await pool.query<RowDataPacket[]>(
      `${graphSELECT_SBSDST} FROM sd_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?
       GROUP BY report_date ORDER BY report_date DESC`,
      dateP,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [stGraph] = await pool.query<RowDataPacket[]>(
      `${graphSELECT_SBSDST} FROM st_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}
       GROUP BY report_date ORDER BY report_date DESC`,
      [...dateP, ...mtParam],
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      spByMatchType: spByMatchType as RowDataPacket[],
      sbByMatchType: sbByMatchType as RowDataPacket[],
      stByMatchType: stByMatchType as RowDataPacket[],
      spGraph: spGraph as RowDataPacket[],
      sbGraph: sbGraph as RowDataPacket[],
      sdGraph: sdGraph as RowDataPacket[],
      stGraph: stGraph as RowDataPacket[],
    };
  },

  // sp_targeting_report grouped by match_type + ad_keyword_status for targeting card.
  async getTargetingBreakdown(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    matchTypes?: string[],
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const mtCond  = matchTypes?.length ? 'AND match_type IN (?)' : '';
    const mtParam = matchTypes?.length ? [matchTypes] : [];

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT match_type, ad_keyword_status,
              COUNT(DISTINCT targeting) AS targeting_count
       FROM sp_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? ${mtCond}
       GROUP BY match_type, ad_keyword_status`,
      [marketplaceId, startDate, endDate, ...mtParam],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // Top N search terms by sales from sp_search_term_report.
  async getTopSearchTerms(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    limit: number,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT search_term, keyword,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases7d),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(purchases7d),0),0),2) AS CPO,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2) AS ROAS,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(sales7d),0),0),2) AS ACoS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS ACoS_percentage,
              ROUND(IFNULL(SUM(clicks)/NULLIF(SUM(impressions),0),0),2) AS CTR
       FROM sp_search_term_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ?
       GROUP BY search_term
       ORDER BY SUM(IFNULL(sales14d,0)) DESC
       LIMIT ?`,
      [marketplaceId, startDate, endDate, limit],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // Active (ENABLED) keywords from sp_targeting_report.
  async getActiveKeywords(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT keyword_id, keyword, keyword_type, match_type, targeting, ad_keyword_status,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases7d),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(purchases7d),0),0),2) AS CPO,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2) AS ROAS,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(sales7d),0),0),2) AS ACoS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS ACoS_percentage,
              ROUND(IFNULL(SUM(clicks)/NULLIF(SUM(impressions),0),0),2) AS CTR,
              ROUND(IFNULL((SUM(purchases7d)/NULLIF(SUM(clicks),0))*100,0),2) AS CVR
       FROM sp_targeting_report
       WHERE marketplace_id=? AND report_date BETWEEN ? AND ? AND ad_keyword_status='ENABLED'
       GROUP BY keyword`,
      [marketplaceId, startDate, endDate],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // SP/SB/SD analytics rows for the all-campaigns analytics table.
  // Uses targeting reports for SP, campaigns reports for SB/SD.
  async getCampaignAnalyticsRows(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    profileId?: string,
  ): Promise<{ sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }> {
    const pool = getTenantPool(dbName);

    const buildConds = (extra?: string[]) => {
      const c = ['report_date BETWEEN ? AND ?', 'marketplace_id = ?'];
      if (profileId) c.push('profile_id = ?');
      if (extra) c.push(...extra);
      return c.join(' AND ');
    };
    const baseP = profileId
      ? [startDate, endDate, marketplaceId, profileId]
      : [startDate, endDate, marketplaceId];

    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_name, campaign_id, campaign_status, profile_id,
              campaign_budget_amount,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(units_sold_clicks7d),0) AS unit_ordered,
              ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(clicks)/NULLIF(SUM(impressions),0),0),2) AS CTR,
              ROUND(IFNULL((SUM(purchases7d)/NULLIF(SUM(clicks),0))*100,0),2) AS CVR,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2) AS ROAS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS ACoS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS ACoS_percentage
       FROM sp_targeting_report
       WHERE ${buildConds()}
       GROUP BY campaign_id ORDER BY report_date DESC`,
      baseP,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, campaign_status, profile_id,
              campaign_budget_amount,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(units_sold),0) AS unit_ordered,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(clicks)/NULLIF(SUM(impressions),0),0),2) AS CTR
       FROM sb_campaigns_report
       WHERE ${buildConds()}
       GROUP BY campaign_name ORDER BY report_date DESC`,
      baseP,
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name, profile_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(clicks)/NULLIF(SUM(impressions),0),0),2) AS CTR
       FROM sd_campaigns_report
       WHERE ${buildConds()}
       GROUP BY campaign_name ORDER BY report_date DESC`,
      baseP,
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      sp: (sp as RowDataPacket[]).map(r => ({ ...r, type: 'SPONSORED_PRODUCTS' })),
      sb: (sb as RowDataPacket[]).map(r => ({ ...r, type: 'SPONSORED_BRANDS', campaign_bidding_strategy: 0 })),
      sd: (sd as RowDataPacket[]).map(r => ({ ...r, type: 'SPONSORED_DISPLAY', campaign_status: null, campaign_bidding_strategy: 0 })),
    };
  },

  // Metrics for a specific list of campaign_ids — used by the campaign list endpoint.
  async getCampaignListMetrics(
    dbName: string,
    campaignIds: string[],
    startDate: string,
    endDate: string,
    marketplaceId?: string,
    profileId?: string,
  ): Promise<{ sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }> {
    if (!campaignIds.length) return { sp: [], sb: [], sd: [] };
    const pool = getTenantPool(dbName);

    const buildBase = (table: string) => {
      const c = ['campaign_id IN (?)', 'report_date BETWEEN ? AND ?'];
      if (marketplaceId) c.push('marketplace_id = ?');
      if (profileId)     c.push('profile_id = ?');
      return `FROM ${table} WHERE ${c.join(' AND ')}`;
    };
    const baseP = (): unknown[] => {
      const p: unknown[] = [[campaignIds], startDate, endDate];
      if (marketplaceId) p.push(marketplaceId);
      if (profileId)     p.push(profileId);
      return p;
    };

    const [sp] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS CTR,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS ACoS,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2) AS RoAS,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(clicks),0),0),2) AS SPC,
              IFNULL(SUM(units_sold_clicks7d),0) AS unit_ordered,
              0 AS new_to_brand_orders, 0 AS detail_page_views,
              0 AS new_to_brand_orders_percentage, 0 AS new_to_brand_sales,
              0 AS new_to_brand_sales_percentage, 0 AS viewable_impressions
       ${buildBase('sp_targeting_report')} GROUP BY campaign_id`,
      baseP(),
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sb] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(units_sold),0) AS unit_ordered,
              ROUND(IFNULL(SUM(new_to_brand_sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS CTR,
              ROUND(IFNULL(SUM(new_to_brand_sales)/NULLIF(SUM(cost),0),0),2) AS RoAS,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(new_to_brand_sales),0))*100,0),2) AS ACoS,
              ROUND(IFNULL(SUM(new_to_brand_units_sold),0)) AS new_to_brand_orders,
              ROUND(IFNULL(SUM(new_to_brand_sales)/NULLIF(SUM(clicks),0),0),2) AS SPC,
              IFNULL(SUM(detail_page_views),0) AS detail_page_views,
              ROUND(IFNULL((SUM(new_to_brand_units_sold)/NULLIF(SUM(units_sold),0))*100,0),2) AS new_to_brand_orders_percentage,
              ROUND(IFNULL(SUM(new_to_brand_sales),0),2) AS new_to_brand_sales,
              ROUND(IFNULL((SUM(new_to_brand_sales)/NULLIF(SUM(sales),0))*100,0),2) AS new_to_brand_sales_percentage,
              IFNULL(SUM(viewable_impressions),0) AS viewable_impressions
       ${buildBase('sb_campaigns_report')} GROUP BY campaign_name`,
      baseP(),
    ).catch(() => [[] as RowDataPacket[], null]);

    const [sd] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS CTR,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS CPC,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) AS ACoS,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2) AS RoAS,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(clicks),0),0),2) AS SPC,
              IFNULL(SUM(units_sold),0) AS unit_ordered,
              ROUND(IFNULL(SUM(new_to_brand_units_sold),0)) AS new_to_brand_orders,
              ROUND(IFNULL((SUM(new_to_brand_units_sold)/NULLIF(SUM(units_sold),0))*100,0),2) AS new_to_brand_orders_percentage,
              IFNULL(SUM(detail_page_views),0) AS detail_page_views,
              ROUND(IFNULL(SUM(new_to_brand_sales),0),2) AS new_to_brand_sales,
              ROUND(IFNULL((SUM(new_to_brand_sales)/NULLIF(SUM(sales),0))*100,0),2) AS new_to_brand_sales_percentage
       ${buildBase('sd_campaigns_report')} GROUP BY campaign_name`,
      baseP(),
    ).catch(() => [[] as RowDataPacket[], null]);

    return {
      sp: sp as RowDataPacket[],
      sb: sb as RowDataPacket[],
      sd: sd as RowDataPacket[],
    };
  },

  // Paginated campaign list from all_campaign_list for analytics list endpoint.
  async listCampaignsMeta(
    dbName: string,
    q: { marketplace_id?: string; campaign_name?: string; ad_type?: string; state?: string; targeting_settings?: string; budget_type?: string; portfolio_id?: string; order_column?: string; order_value?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const SAFE_COLS = new Set(['id','campaign_name','ad_type','state','budget_amount','budget_type','start_date','end_date','created_at']);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id)   { conds.push('marketplace_id = ?');     params.push(q.marketplace_id); }
    if (q.campaign_name)    { conds.push('campaign_name LIKE ?');    params.push(`%${q.campaign_name}%`); }
    if (q.ad_type)          { conds.push('ad_type = ?');             params.push(q.ad_type); }
    if (q.state)            { conds.push('state = ?');               params.push(q.state); }
    if (q.targeting_settings){ conds.push('targeting_settings = ?'); params.push(q.targeting_settings); }
    if (q.budget_type)      { conds.push('budget_type = ?');         params.push(q.budget_type); }
    if (q.portfolio_id)     { conds.push('portfolio_id LIKE ?');     params.push(`%${q.portfolio_id}%`); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const col = q.order_column && SAFE_COLS.has(q.order_column) ? q.order_column : 'id';
    const dir = q.order_value === 'SORT_ASC' ? 'ASC' : 'DESC';

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) as total FROM all_campaign_list ${where}`, params,
    );
    const total = Number((countRows[0] as Record<string, unknown>)['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, campaign_id, campaign_name, ad_type, state, bid_strategy, budget_type,
              start_date, end_date, budget_amount, targeting_settings, portfolio_id,
              marketplace_id, profile_id
       FROM all_campaign_list
       ${where} ORDER BY ${col} ${dir} LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    );
    return { rows, total };
  },

  // All campaigns (no pagination) from all_campaign_list for the no_pagination=true case.
  async listAllCampaignsMeta(
    dbName: string,
    q: { marketplace_id?: string; campaign_name?: string; ad_type?: string; state?: string; targeting_settings?: string },
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id)    { conds.push('marketplace_id = ?');     params.push(q.marketplace_id); }
    if (q.campaign_name)     { conds.push('campaign_name LIKE ?');   params.push(`%${q.campaign_name}%`); }
    if (q.ad_type)           { conds.push('ad_type = ?');            params.push(q.ad_type); }
    if (q.state)             { conds.push('state = ?');              params.push(q.state); }
    if (q.targeting_settings){ conds.push('targeting_settings = ?'); params.push(q.targeting_settings); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, campaign_id, campaign_name, ad_type, state, bid_strategy, budget_type,
              start_date, end_date, budget_amount, targeting_settings, portfolio_id,
              marketplace_id, profile_id
       FROM all_campaign_list ${where}`,
      params,
    );
    return rows;
  },

  // ── Wave 5: Rule Management ───────────────────────────────────────────────

  async listMasterRules(
    dbName: string,
    q: { marketplace_id?: string; rule_type?: string; rule_status?: string; search?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = ['deleted_at IS NULL'];
    const params: unknown[] = [];

    if (q.marketplace_id) { conds.push('marketplace_id = ?'); params.push(q.marketplace_id); }
    if (q.rule_type)      { conds.push('rule_type = ?');      params.push(q.rule_type); }
    if (q.rule_status)    { conds.push('rule_status = ?');    params.push(q.rule_status); }
    if (q.search)         { conds.push('name LIKE ?');        params.push(`%${q.search}%`); }

    const where = `WHERE ${conds.join(' AND ')}`;
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM master_rule_data ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, name, description, rule_type, rule_status, rule_mode, marketplace_id,
              marketplace_name, campaign_list, asin_included, schedule_type, schedule_day,
              schedule_day_name, schedule_week_days, next_execution_time, previous_execution_time,
              created_at, updated_at
       FROM master_rule_data ${where}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);
    return { rows: rows as RowDataPacket[], total };
  },

  async getMasterRuleById(dbName: string, id: number): Promise<{
    master: RowDataPacket | null;
    subRules: RowDataPacket[];
  }> {
    const pool = getTenantPool(dbName);
    const [masterRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, name, description, rule_type, rule_status, rule_mode, marketplace_id,
              marketplace_name, campaign_list, asin_included, schedule_type, schedule_day,
              schedule_day_name, schedule_week_days, next_execution_time, previous_execution_time,
              created_at, updated_at
       FROM master_rule_data WHERE id = ? AND deleted_at IS NULL`,
      [id],
    ).catch(() => [[] as RowDataPacket[], null]);

    const master = (masterRows as RowDataPacket[])[0] ?? null;
    if (!master) return { master: null, subRules: [] };

    const [subRows] = await pool.query<RowDataPacket[]>(
      `SELECT id, master_rule_id, rule_name, rule_type, campaign_list, asin_included, criteria,
              filtered_by, bid_change_type, bid_value, bid_value_type, min_bid, max_bid,
              max_afford_bid, move_from_negative_targeting, move_to_negative_targeting_type,
              move_to_negative_targeting_ids, time_periods, exclude_campaigns, frequency,
              budget_rule_type, budget_date_range, budget_recommended_events, recurrence,
              performance_metric, increase_by_percentage, increased_budget_amount,
              rule_status, marketplace_id, marketplace_name,
              next_execution_time, previous_execution_time, created_at, updated_at
       FROM rule_management WHERE master_rule_id = ? AND deleted_at IS NULL`,
      [id],
    ).catch(() => [[] as RowDataPacket[], null]);

    return { master, subRules: subRows as RowDataPacket[] };
  },

  async createMasterRule(
    dbName: string,
    data: {
      name: string; description?: string; rule_type: string; rule_status: string;
      rule_mode?: string; marketplace_id: string; marketplace_name?: string;
      campaign_list?: string; asin_included?: string; schedule_type?: string;
      schedule_day?: number; schedule_day_name?: string; schedule_week_days?: string;
      schedule_week_day_index?: number;
    },
  ): Promise<number> {
    const pool = getTenantPool(dbName);
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO master_rule_data
         (name, description, rule_type, rule_status, rule_mode, marketplace_id, marketplace_name,
          campaign_list, asin_included, schedule_type, schedule_day, schedule_day_name,
          schedule_week_days, schedule_week_day_index, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        data.name, data.description ?? null, data.rule_type, data.rule_status,
        data.rule_mode ?? null, data.marketplace_id, data.marketplace_name ?? null,
        data.campaign_list ?? null, data.asin_included ?? null,
        data.schedule_type ?? null, data.schedule_day ?? null, data.schedule_day_name ?? null,
        data.schedule_week_days ?? null, data.schedule_week_day_index ?? null,
      ],
    );
    return result.insertId;
  },

  async updateMasterRule(
    dbName: string,
    id: number,
    data: {
      name?: string; description?: string; rule_type?: string; rule_status?: string;
      rule_mode?: string; marketplace_id?: string; marketplace_name?: string;
      campaign_list?: string; asin_included?: string; schedule_type?: string;
      schedule_day?: number; schedule_day_name?: string; schedule_week_days?: string;
    },
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    const sets: string[] = ['updated_at = NOW()'];
    const params: unknown[] = [];
    const cols: Array<[string, unknown]> = [
      ['name', data.name], ['description', data.description],
      ['rule_type', data.rule_type], ['rule_status', data.rule_status],
      ['rule_mode', data.rule_mode], ['marketplace_id', data.marketplace_id],
      ['marketplace_name', data.marketplace_name], ['campaign_list', data.campaign_list],
      ['asin_included', data.asin_included], ['schedule_type', data.schedule_type],
      ['schedule_day', data.schedule_day], ['schedule_day_name', data.schedule_day_name],
      ['schedule_week_days', data.schedule_week_days],
    ];
    for (const [col, val] of cols) {
      if (val !== undefined) { sets.push(`${col} = ?`); params.push(val); }
    }
    await pool.query(`UPDATE master_rule_data SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
  },

  async deleteMasterRule(dbName: string, id: number): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE master_rule_data SET deleted_at = NOW(), updated_at = NOW() WHERE id = ?`, [id],
    );
    await pool.query(
      `UPDATE rule_management SET deleted_at = NOW(), updated_at = NOW() WHERE master_rule_id = ?`, [id],
    );
  },

  async updateRuleStatus(dbName: string, id: number, status: string): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE master_rule_data SET rule_status = ?, updated_at = NOW() WHERE id = ?`, [status, id],
    );
    await pool.query(
      `UPDATE rule_management SET rule_status = ?, updated_at = NOW() WHERE master_rule_id = ?`, [status, id],
    );
  },

  async createSubRule(
    dbName: string,
    data: {
      master_rule_id: number; rule_name: string; rule_type: string; marketplace_id: string;
      marketplace_name?: string; rule_status: string; campaign_list?: string;
      asin_included?: string; criteria?: string; filtered_by?: string;
      bid_change_type?: string; bid_value?: number; bid_value_type?: string;
      min_bid?: number; max_bid?: number; max_afford_bid?: number;
      move_from_negative_targeting?: string; move_to_negative_targeting_type?: string;
      move_to_negative_targeting_ids?: string; time_periods?: string;
      exclude_campaigns?: string; frequency?: string; budget_rule_type?: string;
      budget_date_range?: string; budget_recommended_events?: string; recurrence?: string;
      performance_metric?: string; increase_by_percentage?: number; increased_budget_amount?: number;
    },
  ): Promise<number> {
    const pool = getTenantPool(dbName);
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO rule_management
         (master_rule_id, rule_name, rule_type, marketplace_id, marketplace_name, rule_status,
          campaign_list, asin_included, criteria, filtered_by, bid_change_type, bid_value,
          bid_value_type, min_bid, max_bid, max_afford_bid, move_from_negative_targeting,
          move_to_negative_targeting_type, move_to_negative_targeting_ids, time_periods,
          exclude_campaigns, frequency, budget_rule_type, budget_date_range,
          budget_recommended_events, recurrence, performance_metric, increase_by_percentage,
          increased_budget_amount, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        data.master_rule_id, data.rule_name, data.rule_type, data.marketplace_id,
        data.marketplace_name ?? null, data.rule_status,
        data.campaign_list ?? null, data.asin_included ?? null,
        data.criteria ?? null, data.filtered_by ?? null,
        data.bid_change_type ?? null, data.bid_value ?? null, data.bid_value_type ?? null,
        data.min_bid ?? null, data.max_bid ?? null, data.max_afford_bid ?? null,
        data.move_from_negative_targeting ?? null, data.move_to_negative_targeting_type ?? null,
        data.move_to_negative_targeting_ids ?? null, data.time_periods ?? null,
        data.exclude_campaigns ?? null, data.frequency ?? null,
        data.budget_rule_type ?? null, data.budget_date_range ?? null,
        data.budget_recommended_events ?? null, data.recurrence ?? null,
        data.performance_metric ?? null, data.increase_by_percentage ?? null,
        data.increased_budget_amount ?? null,
      ],
    );
    return result.insertId;
  },

  async deleteSubRulesByMasterId(dbName: string, masterId: number): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE rule_management SET deleted_at = NOW(), updated_at = NOW() WHERE master_rule_id = ?`,
      [masterId],
    );
  },

  async getAppliedRuleLogs(
    dbName: string,
    q: { marketplace_id?: string; rule_id?: string | number; master_rule_id?: string | number; rule_type?: string; campaign_id?: string; start_date?: string; end_date?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id)  { conds.push('marketplace_id = ?');  params.push(q.marketplace_id); }
    if (q.rule_id)         { conds.push('rule_id = ?');         params.push(q.rule_id); }
    if (q.master_rule_id)  { conds.push('master_rule_id = ?');  params.push(q.master_rule_id); }
    if (q.rule_type)       { conds.push('rule_type = ?');       params.push(q.rule_type); }
    if (q.campaign_id)     { conds.push('campaign_id = ?');     params.push(q.campaign_id); }
    if (q.start_date)      { conds.push('date >= ?');           params.push(q.start_date); }
    if (q.end_date)        { conds.push('date <= ?');           params.push(q.end_date); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM adv_applied_rule_logs ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, date, rule_type, rule_id, master_rule_id, advertising_type,
              campaign_id, campaign_name, ad_group_id, ad_group_name, target_id, target_text,
              targeting_expression_type, targeting_expression_value, keyword_id, keyword_text,
              match_type, old_bid, new_bid, old_budget, new_budget, display_change_text,
              remark, marketplace_id, profile_id, marketplace_name, status, created_at
       FROM adv_applied_rule_logs ${where}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);
    return { rows: rows as RowDataPacket[], total };
  },

  async getActionLogs(
    dbName: string,
    q: { marketplace_id?: string; start_date?: string; end_date?: string },
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id) { conds.push('marketplace_id = ?'); params.push(q.marketplace_id); }
    if (q.start_date)     { conds.push('date >= ?');          params.push(q.start_date); }
    if (q.end_date)       { conds.push('date <= ?');          params.push(q.end_date); }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT date,
              COUNT(*) AS total_executions,
              SUM(CASE WHEN status = 'success' OR display_change_text NOT LIKE '%Error%' THEN 1 ELSE 0 END) AS success_count,
              SUM(CASE WHEN status != 'success' OR display_change_text LIKE '%Error%' THEN 1 ELSE 0 END) AS failed_count
       FROM adv_applied_rule_logs ${where}
       GROUP BY date ORDER BY date DESC`,
      params,
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  async getTargetingList(
    dbName: string,
    marketplaceId: string,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT keyword, keyword_type, match_type, targeting, campaign_id, campaign_name
       FROM sp_targeting_report
       WHERE marketplace_id = ? AND ad_keyword_status = 'ENABLED'
       ORDER BY campaign_name, keyword
       LIMIT 500`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  // ── Wave 5: Recommendation Alerts ─────────────────────────────────────────

  async listRecommendationAlerts(
    dbName: string,
    q: { marketplace_id?: string; alert_type?: string; is_read?: boolean | string; start_date?: string; end_date?: string },
    limit: number,
    offset: number,
  ): Promise<{ rows: RowDataPacket[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id) { conds.push('marketplace_id = ?'); params.push(q.marketplace_id); }
    if (q.alert_type)     { conds.push('alert_type = ?');     params.push(q.alert_type); }
    if (q.start_date)     { conds.push('history_date >= ?');  params.push(q.start_date); }
    if (q.end_date)       { conds.push('history_date <= ?');  params.push(q.end_date); }
    if (q.is_read !== undefined) {
      const val = q.is_read === true || q.is_read === 'true' || q.is_read === '1' ? 1 : 0;
      conds.push('is_read = ?');
      params.push(val);
    }

    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';
    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM recommendation_alerts_history ${where}`, params,
    ).catch(() => [[] as RowDataPacket[], null]);
    const total = Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0);

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, history_date, alert_type, column_name, previous_value, new_value,
              json_data, marketplace_id, is_send, is_read, status, created_at
       FROM recommendation_alerts_history ${where}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null]);
    return { rows: rows as RowDataPacket[], total };
  },

  async getUnreadAlertCounts(
    dbName: string,
    marketplaceId: string,
  ): Promise<RowDataPacket[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT alert_type, COUNT(*) AS unread_count
       FROM recommendation_alerts_history
       WHERE marketplace_id = ? AND is_read = 0
       GROUP BY alert_type`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  async markAlertsAsRead(
    dbName: string,
    marketplaceId: string,
    alertTypes?: string[],
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    if (alertTypes?.length) {
      await pool.query(
        `UPDATE recommendation_alerts_history
         SET is_read = 1, updated_at = NOW()
         WHERE marketplace_id = ? AND alert_type IN (?) AND is_read = 0`,
        [marketplaceId, alertTypes],
      ).catch(() => null);
    } else {
      await pool.query(
        `UPDATE recommendation_alerts_history
         SET is_read = 1, updated_at = NOW()
         WHERE marketplace_id = ? AND is_read = 0`,
        [marketplaceId],
      ).catch(() => null);
    }
  },

  // ── Wave 5: Campaign KPI Snapshot ─────────────────────────────────────────

  async getCampaignMetricsSnapshot(
    dbName: string,
    marketplaceId: string,
    startDate: string,
    endDate: string,
    campaignId?: string,
    advertisingType?: string,
  ): Promise<{ sp: RowDataPacket[]; sb: RowDataPacket[]; sd: RowDataPacket[] }> {
    const pool = getTenantPool(dbName);
    const buildConds = (table: string, withCampaignId: boolean) => {
      const c = ['marketplace_id = ?', 'report_date BETWEEN ? AND ?'];
      if (withCampaignId && campaignId) c.push('campaign_id = ?');
      return c.join(' AND ');
    };
    const baseP = (withCampaignId: boolean): unknown[] => {
      const p: unknown[] = [marketplaceId, startDate, endDate];
      if (withCampaignId && campaignId) p.push(campaignId);
      return p;
    };

    const runSP = !advertisingType || advertisingType === 'SPONSORED_PRODUCTS';
    const runSB = !advertisingType || advertisingType === 'SPONSORED_BRANDS';
    const runSD = !advertisingType || advertisingType === 'SPONSORED_DISPLAY';

    const [sp] = runSP ? await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases7d),0) AS orders,
              ROUND(IFNULL(SUM(sales7d),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS cpc,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS ctr,
              ROUND(IFNULL((SUM(purchases7d)/NULLIF(SUM(clicks),0))*100,0),2) AS cvr,
              ROUND(IFNULL(SUM(sales7d)/NULLIF(SUM(cost),0),0),2) AS roas,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales7d),0))*100,0),2) AS acos
       FROM sp_targeting_report
       WHERE ${buildConds('sp_targeting_report', true)}
       GROUP BY campaign_id`,
      baseP(true),
    ).catch(() => [[] as RowDataPacket[], null]) : [[] as RowDataPacket[], null];

    const [sb] = runSB ? await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases),0) AS orders,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS cpc,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS ctr,
              ROUND(IFNULL((SUM(purchases)/NULLIF(SUM(clicks),0))*100,0),2) AS cvr,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2) AS roas,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) AS acos
       FROM sb_campaigns_report
       WHERE ${buildConds('sb_campaigns_report', true)}
       GROUP BY campaign_id`,
      baseP(true),
    ).catch(() => [[] as RowDataPacket[], null]) : [[] as RowDataPacket[], null];

    const [sd] = runSD ? await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, campaign_name,
              IFNULL(SUM(impressions),0) AS impressions,
              IFNULL(SUM(clicks),0) AS clicks,
              IFNULL(SUM(purchases),0) AS orders,
              ROUND(IFNULL(SUM(sales),0),2) AS sales,
              ROUND(IFNULL(SUM(cost),0),2) AS spend,
              ROUND(IFNULL(SUM(cost)/NULLIF(SUM(clicks),0),0),2) AS cpc,
              ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS ctr,
              ROUND(IFNULL((SUM(purchases)/NULLIF(SUM(clicks),0))*100,0),2) AS cvr,
              ROUND(IFNULL(SUM(sales)/NULLIF(SUM(cost),0),0),2) AS roas,
              ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2) AS acos
       FROM sd_campaigns_report
       WHERE ${buildConds('sd_campaigns_report', true)}
       GROUP BY campaign_id`,
      baseP(true),
    ).catch(() => [[] as RowDataPacket[], null]) : [[] as RowDataPacket[], null];

    return {
      sp: sp as RowDataPacket[],
      sb: sb as RowDataPacket[],
      sd: sd as RowDataPacket[],
    };
  },
};
