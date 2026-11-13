import { createRequire } from 'module';
import { fileURLToPath } from 'url';
import { dirname, resolve } from 'path';
import { readFileSync } from 'fs';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { getMarketplaceById, CURRENCY_SYMBOLS } from '../utils/marketplace.data.js';

// Load logos at module init (base64 data URIs — pdfmake local file access is disabled)
const _dir = dirname(fileURLToPath(import.meta.url));
function _loadLogo(rel: string): string {
  try {
    return 'data:image/png;base64,' + readFileSync(resolve(_dir, rel)).toString('base64');
  } catch { return ''; }
}
const _esfLogo = _loadLogo('../../../../client/public/assets/media/esf_logo.png');
const _bbLogo  = _loadLogo('../../../../client/public/assets/media/bidbison_logo.png');
/** The Bid Bison logo as a data URI ('' when the file is not there), for other PDFs. */
export const BIDBISON_LOGO = _bbLogo;

const _require = createRequire(import.meta.url);
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const pdfmakeLib = _require('pdfmake') as any;
const vfsFonts = _require('pdfmake/build/vfs_fonts') as Record<string, string>;

// ── One-time font setup ──────────────────────────────────────────────────────
let _ready = false;
function ensurePdfmake(): void {
  if (_ready) return;
  pdfmakeLib.virtualfs.writeFileSync('Roboto-Regular.ttf',      Buffer.from(vfsFonts['Roboto-Regular.ttf'],      'base64'));
  pdfmakeLib.virtualfs.writeFileSync('Roboto-Medium.ttf',       Buffer.from(vfsFonts['Roboto-Medium.ttf'],       'base64'));
  pdfmakeLib.virtualfs.writeFileSync('Roboto-Italic.ttf',       Buffer.from(vfsFonts['Roboto-Italic.ttf'],       'base64'));
  pdfmakeLib.virtualfs.writeFileSync('Roboto-MediumItalic.ttf', Buffer.from(vfsFonts['Roboto-MediumItalic.ttf'], 'base64'));
  pdfmakeLib.setFonts({
    Roboto: {
      normal:      'Roboto-Regular.ttf',
      bold:        'Roboto-Medium.ttf',
      italics:     'Roboto-Italic.ttf',
      bolditalics: 'Roboto-MediumItalic.ttf',
    },
  });
  pdfmakeLib.setUrlAccessPolicy(() => false);
  pdfmakeLib.setLocalAccessPolicy(() => false);
  _ready = true;
}

// ── Types ────────────────────────────────────────────────────────────────────
export type WeeklyOverall = {
  orderedProductSales: number;
  unitsOrdered: number;
  unitsOrderedB2b: number;
  totalOrderItems: number;
  unitSessionPercentage: number;
  sessions: number;
  pageViews: number;
};

export type WeeklyAdvertising = {
  attributedSales: number;
  cost: number;
  clicks: number;
  impressions: number;
};

// Per-week row used in both history table and line chart
export type WeeklyCombinedHistory = {
  weekLabel: string;
  totalSales: number;     // from fba_sales_and_traffic_report
  orders: number;         // total_order_items from fba
  adSpend: number;        // sum cost from campaign reports
  attributedSales: number;
  acos: number;           // adSpend / attributedSales * 100
  tacos: number;          // adSpend / totalSales * 100
};

export type WeeklyReportData = {
  dateRange: string;
  prevDateRange: string;
  overall: WeeklyOverall;
  overallPrev: WeeklyOverall;
  advertising: WeeklyAdvertising;
  advertisingPrev: WeeklyAdvertising;
  combinedHistory: WeeklyCombinedHistory[];
  advertisingHistory: Array<WeeklyAdvertising & { weekLabel: string; acos: number; roas: number; cpc: number }>;
  campaignType: { sp: number; sb: number; sd: number };
  matchType: Record<string, number>;
  currencySymbol: string;   // e.g. '£', '€', '$'
  currencyCode: string;     // ISO code e.g. 'GBP', 'EUR', 'USD'
  marketplaceName: string;  // e.g. 'United Kingdom', 'Germany'
  salesChannel: string;     // e.g. 'Amazon.co.uk', 'Amazon.de'
};

export type WeeklyAnalysis = {
  salesChange: number;
  salesDirection: 'up' | 'down' | 'flat';
  acos: number;
  acosDirection: 'improved' | 'worsened' | 'flat';
  acosChange: number;
  roas: number;
  nextSteps: string[];
  dateRange: string;
  // Raw metrics for email summary row
  attributedSales: number;
  cost: number;
  cpc: number;
  clicks: number;
  orderedProductSales: number;
  // Marketplace context for email/PDF
  currencySymbol: string;
  marketplaceName: string;
  salesChannel: string;
};

// ── Date helpers ─────────────────────────────────────────────────────────────
function makeDateRanges() {
  const now = new Date();
  const fmt = (d: Date) =>
    d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const end  = new Date(now); end.setDate(now.getDate() - 1);
  const start = new Date(now); start.setDate(now.getDate() - 7);
  const pe   = new Date(now); pe.setDate(now.getDate() - 8);
  const ps   = new Date(now); ps.setDate(now.getDate() - 14);
  return {
    current: `${fmt(start)} – ${fmt(end)}`,
    prev:    `${fmt(ps)} – ${fmt(pe)}`,
  };
}

// ── Formatters ───────────────────────────────────────────────────────────────
// $c is currency-aware — built per-marketplace inside buildDoc / lineChartSvg
const num = (n: number) => n.toLocaleString('en-US');
const pct = (n: number) => n.toFixed(2) + '%';

export function makeCurrencyFmt(symbol: string, code: string): (n: number) => string {
  const noDecimals = code === 'JPY' || code === 'KRW';
  return (n: number) =>
    symbol + n.toLocaleString('en-US', {
      minimumFractionDigits: noDecimals ? 0 : 2,
      maximumFractionDigits: noDecimals ? 0 : 2,
    });
}

function chg(
  curr: number, prev: number,
  fmtType: 'currency' | 'number' | 'percent',
  lowerIsBetter = false,
  fmtCurrency: (n: number) => string = (n) => '$' + n.toFixed(2),
): { text: string; color: string } {
  if (prev === 0) return { text: '-', color: '#94A3B8' };
  const diff    = curr - prev;
  const diffPct = (diff / Math.abs(prev)) * 100;
  const isGood  = lowerIsBetter ? diff <= 0 : diff >= 0;
  const arrow   = diff >= 0 ? '▲' : '▼';
  const absVal  = fmtType === 'currency' ? fmtCurrency(Math.abs(diff))
    : fmtType === 'percent' ? pct(Math.abs(diff))
    : num(Math.abs(diff));
  return {
    text:  `${arrow} ${absVal}   ${diff >= 0 ? '+' : ''}${diffPct.toFixed(2)}%`,
    color: isGood ? '#16A34A' : '#DC2626',
  };
}

// ── SQL helpers ───────────────────────────────────────────────────────────────
// Mirrors dashboard logic: totalSales = order_report_data.item_price (which already
// includes the ad-attributed orders — order sales = ad sales + organic sales)
// Orders = SP purchases7d + SB purchases + SD purchases — SP on the 7-day window the Amazon
// Ads console reports it on (see SP_HAVING_MAP in advertising-filter.util), orders not units.
async function qOverall(pool: Pool, mid: string, dStart: number, dEnd: number): Promise<WeeklyOverall> {
  const [orderRows] = await pool.query<RowDataPacket[]>(`
    SELECT ROUND(COALESCE(SUM(item_price), 0), 2) AS order_sales
    FROM (
      -- Cancellations dropped, duplicate order lines collapsed, see
      -- advertisingRepository.getOrderSales for why both are necessary.
      SELECT amazon_order_id, sku, MAX(item_price) AS item_price
      FROM order_report_data
      WHERE marketplace_id = ?
        AND purchase_date_n >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
        AND purchase_date_n <  DATE_SUB(CURDATE(), INTERVAL ? DAY)
        AND COALESCE(order_status, '') NOT LIKE 'Cancel%'
        AND COALESCE(item_status, '')  NOT LIKE 'Cancel%'
      GROUP BY amazon_order_id, sku
    ) _lines
  `, [mid, dStart, dEnd]).catch(() => [[]] as [RowDataPacket[]]);

  const [adRows] = await pool.query<RowDataPacket[]>(`
    SELECT
      COALESCE(SUM(attr_sales),     0) AS attr_sales,
      COALESCE(SUM(unit_ordered),   0) AS unit_ordered
    FROM (
      SELECT sales7d    AS attr_sales, purchases7d AS unit_ordered
        FROM sp_campaigns_report
       WHERE marketplace_id = ?
         AND report_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
         AND report_date <  DATE_SUB(CURDATE(), INTERVAL ? DAY)
      UNION ALL
      SELECT sales AS attr_sales, purchases AS unit_ordered
        FROM sb_campaigns_report
       WHERE marketplace_id = ?
         AND report_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
         AND report_date <  DATE_SUB(CURDATE(), INTERVAL ? DAY)
      UNION ALL
      SELECT sales AS attr_sales, purchases AS unit_ordered
        FROM sd_campaigns_report
       WHERE marketplace_id = ?
         AND report_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
         AND report_date <  DATE_SUB(CURDATE(), INTERVAL ? DAY)
    ) _c
  `, [mid, dStart, dEnd, mid, dStart, dEnd, mid, dStart, dEnd]).catch(() => [[]] as [RowDataPacket[]]);

  const orderSales = Number((orderRows as RowDataPacket[])[0]?.['order_sales']) || 0;
  const unitOrdered = Number((adRows as RowDataPacket[])[0]?.['unit_ordered'])  || 0;

  return {
    // Order sales alone. They already contain the ad-attributed ones — order
    // sales = ad sales + organic sales — so adding attr_sales counted every
    // ad-driven order twice and overstated the report's headline figure.
    orderedProductSales:   orderSales,
    unitsOrdered:          unitOrdered,
    unitsOrderedB2b:       0,
    totalOrderItems:       unitOrdered,
    unitSessionPercentage: 0,
    sessions:              0,
    pageViews:             0,
  };
}

async function qAdvertising(pool: Pool, mid: string, dStart: number, dEnd: number): Promise<WeeklyAdvertising> {
  const [rows] = await pool.query<RowDataPacket[]>(`
    SELECT
      COALESCE(SUM(cost),            0) AS cost,
      COALESCE(SUM(attributed_sales),0) AS sales,
      COALESCE(SUM(clicks),          0) AS clicks,
      COALESCE(SUM(impressions),     0) AS impr
    FROM (
      SELECT cost, sales7d AS attributed_sales, clicks, impressions
        FROM sp_campaigns_report
       WHERE marketplace_id = ?
         AND report_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
         AND report_date <  DATE_SUB(CURDATE(), INTERVAL ? DAY)
      UNION ALL
      SELECT cost, sales  AS attributed_sales, clicks, impressions
        FROM sb_campaigns_report
       WHERE marketplace_id = ?
         AND report_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
         AND report_date <  DATE_SUB(CURDATE(), INTERVAL ? DAY)
      UNION ALL
      SELECT cost, sales  AS attributed_sales, clicks, impressions
        FROM sd_campaigns_report
       WHERE marketplace_id = ?
         AND report_date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
         AND report_date <  DATE_SUB(CURDATE(), INTERVAL ? DAY)
    ) _c
  `, [mid, dStart, dEnd, mid, dStart, dEnd, mid, dStart, dEnd]).catch(() => [[]] as [RowDataPacket[]]);
  const r = (rows as RowDataPacket[])[0] ?? {};
  return {
    attributedSales: Number(r['sales'])  || 0,
    cost:            Number(r['cost'])   || 0,
    clicks:          Number(r['clicks']) || 0,
    impressions:     Number(r['impr'])   || 0,
  };
}

// Combined history: merges fba overall + advertising data by calendar week (last 4 weeks)
async function qCombinedHistory(pool: Pool, mid: string): Promise<WeeklyCombinedHistory[]> {
  const [adRows] = await pool.query<RowDataPacket[]>(`
    SELECT yw,
      DATE_FORMAT(MIN(ws), '%m/%d') AS ws_fmt,
      DATE_FORMAT(MAX(we), '%m/%d') AS we_fmt,
      SUM(cost)           AS cost,
      SUM(attr_sales)     AS attr_sales,
      SUM(unit_ordered)   AS unit_ordered,
      SUM(clicks)         AS clicks,
      SUM(impressions)    AS impr
    FROM (
      SELECT YEARWEEK(report_date,1) AS yw, MIN(report_date) AS ws, MAX(report_date) AS we,
             SUM(cost) AS cost, SUM(sales7d) AS attr_sales, SUM(purchases7d) AS unit_ordered,
             SUM(clicks) AS clicks, SUM(impressions) AS impressions
        FROM sp_campaigns_report
       WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 35 DAY)
       GROUP BY YEARWEEK(report_date,1)
      UNION ALL
      SELECT YEARWEEK(report_date,1), MIN(report_date), MAX(report_date),
             SUM(cost), SUM(sales), SUM(purchases), SUM(clicks), SUM(impressions)
        FROM sb_campaigns_report
       WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 35 DAY)
       GROUP BY YEARWEEK(report_date,1)
      UNION ALL
      SELECT YEARWEEK(report_date,1), MIN(report_date), MAX(report_date),
             SUM(cost), SUM(sales), SUM(purchases), SUM(clicks), SUM(impressions)
        FROM sd_campaigns_report
       WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 35 DAY)
       GROUP BY YEARWEEK(report_date,1)
    ) _u
    GROUP BY yw
    ORDER BY yw DESC
    LIMIT 4
  `, [mid, mid, mid]).catch(() => [[]] as [RowDataPacket[]]);

  // Order revenue from order_report_data (mirrors dashboard TACoS source)
  const [ovRows] = await pool.query<RowDataPacket[]>(`
    SELECT yw, ROUND(COALESCE(SUM(item_price), 0), 2) AS order_sales
    FROM (
      SELECT YEARWEEK(purchase_date_n, 1) AS yw, amazon_order_id, sku,
             MAX(item_price) AS item_price
      FROM order_report_data
      WHERE marketplace_id = ? AND purchase_date_n >= DATE_SUB(CURDATE(), INTERVAL 35 DAY)
        AND COALESCE(order_status, '') NOT LIKE 'Cancel%'
        AND COALESCE(item_status, '')  NOT LIKE 'Cancel%'
      GROUP BY YEARWEEK(purchase_date_n, 1), amazon_order_id, sku
    ) _lines
    GROUP BY yw
  `, [mid]).catch(() => [[]] as [RowDataPacket[]]);

  const ovMap = new Map((ovRows as RowDataPacket[]).map(r => [String(r['yw']), r as RowDataPacket]));

  return (adRows as RowDataPacket[]).map(r => {
    const ov         = ovMap.get(String(r['yw']));
    const orderSales = Number(ov?.['order_sales']) || 0;
    const adSpend    = Number(r['cost'])           || 0;
    // Still needed for ACoS (ad spend over AD sales), which was always right.
    const attrSales  = Number(r['attr_sales'])     || 0;
    // Order sales are the total on their own; the previous `+ attrSales` copied
    // the dashboard's double-count, which has now been corrected there too.
    const totalSales = orderSales;
    const orders     = Number(r['unit_ordered'])   || 0;
    return {
      weekLabel:       `${String(r['ws_fmt'])} – ${String(r['we_fmt'])}`,
      totalSales,
      orders,
      adSpend,
      attributedSales: attrSales,
      acos:  adSpend > 0 && attrSales > 0  ? (adSpend / attrSales)  * 100 : 0,
      tacos: adSpend > 0 && totalSales > 0 ? (adSpend / totalSales) * 100 : 0,
    };
  });
}

async function qAdvertisingHistory(
  pool: Pool, mid: string,
): Promise<Array<WeeklyAdvertising & { weekLabel: string; acos: number; roas: number; cpc: number }>> {
  const [rows] = await pool.query<RowDataPacket[]>(`
    SELECT yw,
      DATE_FORMAT(MIN(ws), '%m/%d/%Y') AS ws,
      DATE_FORMAT(MAX(we), '%m/%d/%Y') AS we,
      SUM(cost)             AS cost,
      SUM(attributed_sales) AS sales,
      SUM(clicks)           AS clicks,
      SUM(impressions)      AS impr
    FROM (
      SELECT YEARWEEK(report_date,1) AS yw, MIN(report_date) AS ws, MAX(report_date) AS we,
             SUM(cost) AS cost, SUM(sales7d) AS attributed_sales,
             SUM(clicks) AS clicks, SUM(impressions) AS impressions
        FROM sp_campaigns_report
       WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 35 DAY)
       GROUP BY YEARWEEK(report_date,1)
      UNION ALL
      SELECT YEARWEEK(report_date,1), MIN(report_date), MAX(report_date),
             SUM(cost), SUM(sales), SUM(clicks), SUM(impressions)
        FROM sb_campaigns_report
       WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 35 DAY)
       GROUP BY YEARWEEK(report_date,1)
      UNION ALL
      SELECT YEARWEEK(report_date,1), MIN(report_date), MAX(report_date),
             SUM(cost), SUM(sales), SUM(clicks), SUM(impressions)
        FROM sd_campaigns_report
       WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 35 DAY)
       GROUP BY YEARWEEK(report_date,1)
    ) _u
    GROUP BY yw
    ORDER BY yw DESC
    LIMIT 4
  `, [mid, mid, mid]).catch(() => [[]] as [RowDataPacket[]]);

  return (rows as RowDataPacket[]).map(r => {
    const sales  = Number(r['sales'])  || 0;
    const cost   = Number(r['cost'])   || 0;
    const clicks = Number(r['clicks']) || 0;
    return {
      weekLabel:      `${String(r['ws'])} – ${String(r['we'])}`,
      attributedSales: sales,
      cost,
      clicks,
      impressions: Number(r['impr']) || 0,
      acos: cost > 0 && sales > 0 ? (cost / sales) * 100 : 0,
      roas: cost > 0 ? sales / cost : 0,
      cpc:  clicks > 0 ? cost / clicks : 0,
    };
  });
}

async function qCampaignType(pool: Pool, mid: string): Promise<{ sp: number; sb: number; sd: number }> {
  const run = async (table: string, col: string): Promise<number> => {
    try {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT COALESCE(SUM(${col}),0) AS s FROM ${table}
          WHERE marketplace_id=? AND report_date>=DATE_SUB(CURDATE(),INTERVAL 7 DAY)
            AND report_date<CURDATE()`,
        [mid],
      );
      return Number((rows as RowDataPacket[])[0]?.['s']) || 0;
    } catch { return 0; }
  };
  const [sp, sb, sd] = await Promise.all([
    run('sp_campaigns_report', 'sales7d'),
    run('sb_campaigns_report', 'sales'),
    run('sd_campaigns_report', 'sales'),
  ]);
  return { sp, sb, sd };
}

async function qMatchType(pool: Pool, mid: string): Promise<Record<string, number>> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(`
      SELECT UPPER(TRIM(match_type)) AS mt, SUM(sales7d) AS sales
        FROM sp_keywords_report
       WHERE marketplace_id=? AND report_date>=DATE_SUB(CURDATE(),INTERVAL 7 DAY)
         AND report_date<CURDATE() AND match_type IS NOT NULL AND match_type!=''
       GROUP BY UPPER(TRIM(match_type))
      UNION ALL
      SELECT UPPER(TRIM(match_type)), SUM(attributed_sales_14d)
        FROM sb_keywords_report
       WHERE marketplace_id=? AND report_date>=DATE_SUB(CURDATE(),INTERVAL 7 DAY)
         AND report_date<CURDATE() AND match_type IS NOT NULL AND match_type!=''
       GROUP BY UPPER(TRIM(match_type))
    `, [mid, mid]);
    const result: Record<string, number> = {};
    for (const r of rows as RowDataPacket[]) {
      const k = ['BROAD', 'EXACT', 'PHRASE'].includes(String(r['mt']))
        ? String(r['mt']).toLowerCase() : 'other';
      result[k] = (result[k] ?? 0) + (Number(r['sales']) || 0);
    }
    return result;
  } catch { return {}; }
}

// ── Main data fetch ───────────────────────────────────────────────────────────
export async function fetchWeeklyReportData(pool: Pool, marketplaceId: string): Promise<WeeklyReportData> {
  const dr = makeDateRanges();
  const [
    overall, overallPrev,
    advertising, advertisingPrev,
    combinedHistory, advertisingHistory,
    campaignType, matchType,
  ] = await Promise.all([
    qOverall(pool, marketplaceId, 7, 0),
    qOverall(pool, marketplaceId, 14, 7),
    qAdvertising(pool, marketplaceId, 7, 0),
    qAdvertising(pool, marketplaceId, 14, 7),
    qCombinedHistory(pool, marketplaceId),
    qAdvertisingHistory(pool, marketplaceId),
    qCampaignType(pool, marketplaceId),
    qMatchType(pool, marketplaceId),
  ]);
  const entry          = getMarketplaceById(marketplaceId);
  const currencyCode   = entry?.currency_code ?? 'USD';
  const currencySymbol = (currencyCode && CURRENCY_SYMBOLS[currencyCode]) ? CURRENCY_SYMBOLS[currencyCode] : '$';
  const marketplaceName = entry?.name ?? marketplaceId;
  const salesChannel    = entry?.sales_channel ?? '';

  return { dateRange: dr.current, prevDateRange: dr.prev, overall, overallPrev, advertising, advertisingPrev, combinedHistory, advertisingHistory, campaignType, matchType, currencySymbol, currencyCode, marketplaceName, salesChannel };
}

// ── Analysis (for email body) ─────────────────────────────────────────────────
export function generateWeeklyAnalysis(data: WeeklyReportData): WeeklyAnalysis {
  const { overall, overallPrev, advertising, advertisingPrev } = data;

  const salesChange = overallPrev.orderedProductSales > 0
    ? ((overall.orderedProductSales - overallPrev.orderedProductSales) / overallPrev.orderedProductSales) * 100 : 0;
  const salesDirection = salesChange > 1 ? 'up' : salesChange < -1 ? 'down' : 'flat';

  const acos     = advertising.cost > 0 && advertising.attributedSales > 0
    ? (advertising.cost / advertising.attributedSales) * 100 : 0;
  const acosPrev = advertisingPrev.cost > 0 && advertisingPrev.attributedSales > 0
    ? (advertisingPrev.cost / advertisingPrev.attributedSales) * 100 : 0;
  const acosChange = acos - acosPrev;
  const acosDirection = acosChange < -1 ? 'improved' : acosChange > 1 ? 'worsened' : 'flat';

  const roas = advertising.cost > 0 ? advertising.attributedSales / advertising.cost : 0;

  const steps: string[] = [];
  if (acos > 40)
    steps.push('Review your top spending campaigns, pause keywords with high ACoS and no conversions.');
  else if (acos > 0 && acos < 15)
    steps.push('ACoS is excellent, consider increasing budgets on top-performing campaigns to scale sales.');
  if (salesDirection === 'down')
    steps.push('Sales declined this week, check for campaigns hitting budget caps or listing suppression issues.');
  if (roas > 0 && roas < 2)
    steps.push('ROAS is below 2x, focus budget on highest-converting keywords and pause poor performers.');
  const ctr = advertising.impressions > 0 ? advertising.clicks / advertising.impressions : 0;
  if (ctr > 0 && ctr < 0.002)
    steps.push('Click-through rate is low, consider refreshing ad creatives or reviewing keyword relevance.');
  if (steps.length === 0)
    steps.push('Campaigns are performing well, maintain current strategy and monitor weekly trends.');

  const cpc = advertising.clicks > 0 ? advertising.cost / advertising.clicks : 0;

  return {
    salesChange, salesDirection,
    acos, acosDirection, acosChange,
    roas,
    nextSteps: steps.slice(0, 3),
    dateRange: data.dateRange,
    attributedSales:     advertising.attributedSales,
    cost:                advertising.cost,
    cpc,
    clicks:              advertising.clicks,
    orderedProductSales: overall.orderedProductSales,
    currencySymbol:  data.currencySymbol,
    marketplaceName: data.marketplaceName,
    salesChannel:    data.salesChannel,
  };
}

// ── PDF helpers ───────────────────────────────────────────────────────────────
function donutSvg(segments: { value: number; color: string }[], size = 100): string {
  const total = segments.reduce((s, x) => s + x.value, 0);
  if (total === 0) {
    return `<svg width="${size}" height="${size}" xmlns="http://www.w3.org/2000/svg"><circle cx="${size / 2}" cy="${size / 2}" r="${size * 0.35}" fill="none" stroke="#E2E8F0" stroke-width="${size * 0.15}"/></svg>`;
  }
  const cx = size / 2, cy = size / 2, R = size * 0.4, r = size * 0.23;
  const gapRad = (2 * Math.PI) / 180;
  const active = segments.filter(s => s.value > 0);
  let paths: string;
  if (active.length === 1) {
    const mid = (R + r) / 2;
    paths = `<circle cx="${cx}" cy="${cy}" r="${mid.toFixed(1)}" fill="none" stroke="${active[0].color}" stroke-width="${(R - r).toFixed(1)}"/>`;
  } else {
    paths = '';
    let angle = -Math.PI / 2;
    for (const seg of segments) {
      if (seg.value <= 0) continue;
      const a = (seg.value / total) * 2 * Math.PI - gapRad;
      if (a <= 0) continue;
      const x1 = cx + R * Math.cos(angle), y1 = cy + R * Math.sin(angle);
      const x2 = cx + R * Math.cos(angle + a), y2 = cy + R * Math.sin(angle + a);
      const ix1 = cx + r * Math.cos(angle), iy1 = cy + r * Math.sin(angle);
      const ix2 = cx + r * Math.cos(angle + a), iy2 = cy + r * Math.sin(angle + a);
      const la = a > Math.PI ? 1 : 0;
      paths += `<path d="M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${R} ${R} 0 ${la} 1 ${x2.toFixed(1)} ${y2.toFixed(1)} L ${ix2.toFixed(1)} ${iy2.toFixed(1)} A ${r} ${r} 0 ${la} 0 ${ix1.toFixed(1)} ${iy1.toFixed(1)} Z" fill="${seg.color}"/>`;
      angle += a + gapRad;
    }
  }
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">${paths}</svg>`;
}

// Line chart: Attributed Sales vs Ad Spend over N weeks (chronological order, oldest left)
function lineChartSvg(weeks: WeeklyCombinedHistory[], fmt: (n: number) => string): string {
  const W = 535, H = 210;
  const lm = 72, rm = 20, tm = 36, bm = 44;
  const pw = W - lm - rm;
  const ph = H - tm - bm;

  const salesData = weeks.map(w => w.attributedSales);
  const spendData = weeks.map(w => w.adSpend);
  const maxVal    = Math.max(...salesData, ...spendData, 1);
  // Round max up to a clean multiple for y-axis
  const yMax = Math.ceil(maxVal / 1000) * 1000 || 1;

  const n = weeks.length;
  const xPos = (i: number): number => lm + (n <= 1 ? pw / 2 : (i / (n - 1)) * pw);
  const yPos = (v: number): number => tm + ph * (1 - v / yMax);

  // Y-axis grid + labels (4 levels)
  let grid = '';
  for (let t = 1; t <= 4; t++) {
    const frac = t / 4;
    const y = (tm + ph * (1 - frac)).toFixed(1);
    const label = fmt(Math.round(yMax * frac));
    grid += `<line x1="${lm}" y1="${y}" x2="${W - rm}" y2="${y}" stroke="#E2E8F0" stroke-width="0.5" stroke-dasharray="3,3"/>`;
    grid += `<text x="${lm - 6}" y="${(Number(y) + 3.5).toFixed(1)}" text-anchor="end" font-size="7" font-family="sans-serif" fill="#94A3B8">${label}</text>`;
  }

  // Build polyline point strings
  const salesPoints = weeks.map((_, i) => `${xPos(i).toFixed(1)},${yPos(salesData[i]).toFixed(1)}`).join(' ');
  const spendPoints = weeks.map((_, i) => `${xPos(i).toFixed(1)},${yPos(spendData[i]).toFixed(1)}`).join(' ');

  // Area fills (subtle)
  const salesArea  = `${lm},${(tm + ph).toFixed(1)} ` + salesPoints + ` ${(W - rm)},${(tm + ph).toFixed(1)}`;
  const spendArea  = `${lm},${(tm + ph).toFixed(1)} ` + spendPoints + ` ${(W - rm)},${(tm + ph).toFixed(1)}`;

  // Dots + value labels
  let salesDots = '', spendDots = '';
  for (let i = 0; i < weeks.length; i++) {
    const sx = xPos(i).toFixed(1), sy = yPos(salesData[i]).toFixed(1);
    const dx = xPos(i).toFixed(1), dy = yPos(spendData[i]).toFixed(1);
    salesDots += `<circle cx="${sx}" cy="${sy}" r="3.5" fill="#2563EB" stroke="#fff" stroke-width="1"/>`;
    salesDots += `<text x="${sx}" y="${(Number(sy) - 7).toFixed(1)}" text-anchor="middle" font-size="6.5" font-family="sans-serif" fill="#2563EB">${fmt(Math.round(salesData[i]))}</text>`;
    spendDots += `<circle cx="${dx}" cy="${dy}" r="3.5" fill="#E8A020" stroke="#fff" stroke-width="1"/>`;
    spendDots += `<text x="${dx}" y="${(Number(dy) - 7).toFixed(1)}" text-anchor="middle" font-size="6.5" font-family="sans-serif" fill="#E8A020">${fmt(Math.round(spendData[i]))}</text>`;
  }

  // X-axis labels
  let xLabels = '';
  for (let i = 0; i < weeks.length; i++) {
    xLabels += `<text x="${xPos(i).toFixed(1)}" y="${(H - bm + 14).toFixed(1)}" text-anchor="middle" font-size="7" font-family="sans-serif" fill="#64748B">${weeks[i].weekLabel}</text>`;
  }

  // Legend
  const lx = W - rm - 140;
  const legend = `
    <rect x="${lx}" y="${tm - 24}" width="9" height="9" rx="2" fill="#2563EB" opacity="0.9"/>
    <text x="${lx + 13}" y="${tm - 16}" font-size="7.5" font-family="sans-serif" fill="#374151">Attributed Sales</text>
    <rect x="${lx}" y="${tm - 12}" width="9" height="9" rx="2" fill="#E8A020" opacity="0.9"/>
    <text x="${lx + 13}" y="${tm - 4}" font-size="7.5" font-family="sans-serif" fill="#374151">Ad Spend</text>
  `;

  return `<svg width="${W}" height="${H}" xmlns="http://www.w3.org/2000/svg">
    ${grid}
    <line x1="${lm}" y1="${tm}" x2="${lm}" y2="${H - bm}" stroke="#CBD5E1" stroke-width="0.5"/>
    <line x1="${lm}" y1="${H - bm}" x2="${W - rm}" y2="${H - bm}" stroke="#CBD5E1" stroke-width="0.5"/>
    <polygon points="${salesArea}" fill="#2563EB" opacity="0.06"/>
    <polygon points="${spendArea}" fill="#E8A020" opacity="0.06"/>
    <polyline points="${salesPoints}" fill="none" stroke="#2563EB" stroke-width="2" stroke-linejoin="round"/>
    <polyline points="${spendPoints}" fill="none" stroke="#E8A020" stroke-width="2" stroke-linejoin="round"/>
    ${salesDots}
    ${spendDots}
    ${xLabels}
    ${legend}
  </svg>`;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function metricCard(label: string, value: string, change: { text: string; color: string }): any {
  return {
    stack: [
      { text: label, fontSize: 7, bold: true, color: '#94A3B8', characterSpacing: 0.4, margin: [0, 0, 0, 5] },
      { text: value, fontSize: 17, bold: true, color: '#0F1923', margin: [0, 0, 0, 4] },
      { text: change.text, fontSize: 7.5, color: change.color },
    ],
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function sectionTitle(text: string): any[] {
  return [
    { text, fontSize: 11, bold: true, color: '#1E293B', margin: [0, 18, 0, 3] },
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 535, y2: 0, lineWidth: 0.5, lineColor: '#CBD5E1' }], margin: [0, 0, 0, 8] },
  ];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const metricLayout: any = {
  hLineWidth: (i: number, node: any) => (i === 0 || i === node.table.body.length) ? 1 : 0,
  vLineWidth: () => 1,
  hLineColor: () => '#E2E8F0',
  vLineColor: () => '#E2E8F0',
  fillColor:  () => '#F8FAFB',
  paddingLeft:   () => 12,
  paddingRight:  () => 12,
  paddingTop:    () => 12,
  paddingBottom: () => 12,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export const dataLayout: any = {
  hLineWidth: (i: number, node: any) => (i <= 1 || i === node.table.body.length) ? 1 : 0.5,
  vLineWidth: () => 0,
  hLineColor: (i: number) => i <= 1 ? '#CBD5E1' : '#E2E8F0',
  fillColor:  (row: number) => row === 0 ? '#F1F5F9' : row % 2 === 0 ? '#F8FAFC' : null,
  paddingLeft:   () => 7,
  paddingRight:  () => 7,
  paddingTop:    (i: number) => i === 0 ? 7 : 5,
  paddingBottom: (i: number) => i === 0 ? 7 : 5,
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function th(text: string): any {
  return { text, fontSize: 7.5, bold: true, color: '#475569' };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function td(text: string, align: 'left' | 'right' = 'right'): any {
  return { text, fontSize: 8, color: '#1E293B', alignment: align };
}

// ── PDF document builder ──────────────────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildDoc(data: WeeklyReportData, userName: string): any {
  const { overall, overallPrev, advertising, advertisingPrev } = data;

  // Marketplace-aware currency formatter — same symbol as dashboard (£, €, $, ...)
  const $c = makeCurrencyFmt(data.currencySymbol, data.currencyCode);
  // Convenience wrapper so callers don't have to repeat $c everywhere
  const chgC = (curr: number, prev: number, lowerIsBetter = false) =>
    chg(curr, prev, 'currency', lowerIsBetter, $c);

  // Derived current-week values
  const tacos     = overall.orderedProductSales > 0 ? (advertising.cost / overall.orderedProductSales) * 100 : 0;
  const tacosPrev = overallPrev.orderedProductSales > 0 ? (advertisingPrev.cost / overallPrev.orderedProductSales) * 100 : 0;
  const acos      = advertising.cost > 0 && advertising.attributedSales > 0 ? (advertising.cost / advertising.attributedSales) * 100 : 0;
  const acosPrev  = advertisingPrev.cost > 0 && advertisingPrev.attributedSales > 0 ? (advertisingPrev.cost / advertisingPrev.attributedSales) * 100 : 0;
  const roas      = advertising.cost > 0 ? advertising.attributedSales / advertising.cost : 0;
  const roasPrev  = advertisingPrev.cost > 0 ? advertisingPrev.attributedSales / advertisingPrev.cost : 0;
  const cpc       = advertising.clicks > 0 ? advertising.cost / advertising.clicks : 0;
  const cpcPrev   = advertisingPrev.clicks > 0 ? advertisingPrev.cost / advertisingPrev.clicks : 0;

  // Campaign type donut
  const { sp, sb, sd } = data.campaignType;
  const ctTotal = sp + sb + sd;
  const ctSegments = [
    { value: sp, color: '#E8A020' },
    { value: sb, color: '#2563EB' },
    { value: sd, color: '#16A34A' },
  ];

  // Match type donut
  const mtColors: Record<string, string> = { broad: '#E8A020', exact: '#2563EB', phrase: '#16A34A', other: '#94A3B8' };
  const mtEntries = Object.entries(data.matchType);
  const mtTotal   = mtEntries.reduce((s, [, v]) => s + v, 0);
  const mtSegments = mtEntries.map(([k, v]) => ({ value: v, color: mtColors[k] ?? '#94A3B8' }));

  // Line chart: reverse so oldest week is on left
  const chartWeeks = [...data.combinedHistory].reverse();

  const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  return {
    pageSize:    'A4',
    pageMargins: [30, 40, 30, 40],
    defaultStyle: { font: 'Roboto', fontSize: 9, color: '#374151' },

    content: [
      // ── Header ──────────────────────────────────────────────────────────────
      {
        columns: [
          // Left: ESF logo + report title + marketplace + date
          {
            stack: [
              _esfLogo
                ? { image: _esfLogo, fit: [110, 32], margin: [0, 0, 0, 6] }
                : { text: 'eStore Factory', fontSize: 11, bold: true, color: '#64748B', margin: [0, 0, 0, 6] },
              { text: 'Amazon Weekly Sales Summary', fontSize: 17, bold: true, color: '#0F1923' },
              {
                text: [
                  { text: `${data.salesChannel}`, fontSize: 9, bold: true, color: '#E8A020' },
                  { text: `  ·  ${data.marketplaceName}`, fontSize: 9, color: '#64748B' },
                ],
                margin: [0, 3, 0, 0],
              },
              { text: `Last Week  ${data.dateRange}`, fontSize: 8, color: '#94A3B8', margin: [0, 2, 0, 0] },
            ],
          },
          // Right: Bid Bison logo + brand + seller + date
          {
            stack: [
              {
                columns: [
                  _bbLogo
                    ? { image: _bbLogo, fit: [22, 22], width: 26, margin: [0, 1, 0, 0] }
                    : {},
                  { text: 'Bid Bison', fontSize: 14, bold: true, color: '#E8A020', alignment: 'left' },
                ],
                columnGap: 4,
                alignment: 'right',
              },
              { text: `Seller: ${userName}`, fontSize: 8, color: '#94A3B8', alignment: 'right', margin: [0, 3, 0, 0] },
              { text: `Exported: ${today}`, fontSize: 8, color: '#94A3B8', alignment: 'right' },
            ],
            width: 160,
          },
        ],
        margin: [0, 0, 0, 4],
      },
      { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 535, y2: 0, lineWidth: 1, lineColor: '#E2E8F0' }], margin: [0, 0, 0, 0] },

      // ── 1. Overall Performance of Last Week ──────────────────────────────────
      ...sectionTitle('Overall Performance of Last Week'),
      {
        table: {
          widths: ['*', '*', '*', '*', '*'],
          body: [[
            metricCard('TOTAL SALES', $c(overall.orderedProductSales),
              chgC(overall.orderedProductSales, overallPrev.orderedProductSales)),
            metricCard('ORDERS', num(overall.totalOrderItems),
              chg(overall.totalOrderItems, overallPrev.totalOrderItems, 'number')),
            metricCard('AD SPEND', $c(advertising.cost),
              chgC(advertising.cost, advertisingPrev.cost, true)),
            metricCard('ACOS', pct(acos),
              chg(acos, acosPrev, 'percent', true)),
            metricCard('TACOS', pct(tacos),
              chg(tacos, tacosPrev, 'percent', true)),
          ]],
        },
        layout: metricLayout,
      },

      // ── 2. Advertising Performance of Last Week ──────────────────────────────
      ...sectionTitle('Advertising Performance of Last Week'),
      {
        table: {
          widths: ['*', '*', '*', '*', '*'],
          body: [[
            metricCard('ATTRIBUTED SALES', $c(advertising.attributedSales),
              chgC(advertising.attributedSales, advertisingPrev.attributedSales)),
            metricCard('COST', $c(advertising.cost),
              chgC(advertising.cost, advertisingPrev.cost, true)),
            metricCard('ACOS', pct(acos),
              chg(acos, acosPrev, 'percent', true)),
            metricCard('ROAS (14 DAY)', `${data.currencySymbol}${roas.toFixed(2)}`,
              chg(roas, roasPrev, 'number')),
            metricCard('CPC', $c(cpc),
              chgC(cpc, cpcPrev, true)),
          ]],
        },
        layout: metricLayout,
      },

      // ── 3. Overall Performance by Week (4 weeks) ─────────────────────────────
      ...sectionTitle('Overall Performance by Week'),
      {
        table: {
          headerRows: 1,
          widths: [90, 70, 55, 58, 50, 55],
          body: [
            [
              th('Week'), th('Total Sales'), th('Orders'),
              th('Ad Spend'), th('ACoS'), th('TACoS'),
            ],
            ...data.combinedHistory.map(r => [
              td(r.weekLabel, 'left'),
              td($c(r.totalSales)),
              td(num(r.orders)),
              td($c(r.adSpend)),
              td(r.acos > 0 ? pct(r.acos) : '-'),
              td(r.tacos > 0 ? pct(r.tacos) : '-'),
            ]),
            ...(data.combinedHistory.length === 0
              ? [[{ text: 'No data available', fontSize: 8, color: '#94A3B8', colSpan: 6, alignment: 'center' }, {}, {}, {}, {}, {}]]
              : []),
          ],
        },
        layout: dataLayout,
      },

      // ── 4. Advertising Performance by Week (4 weeks) ─────────────────────────
      ...sectionTitle('Advertising Performance by Week'),
      {
        table: {
          headerRows: 1,
          widths: [90, 70, 55, 45, 55, 48, 65, 42],
          body: [
            [
              th('Week'), th('Attributed Sales'), th('Cost'), th('ACoS'),
              th('RoAS (14 day)'), th('Clicks'), th('Impressions'), th('CPC'),
            ],
            ...data.advertisingHistory.map(r => [
              td(r.weekLabel, 'left'),
              td($c(r.attributedSales)),
              td($c(r.cost)),
              td(pct(r.acos)),
              td(`${data.currencySymbol}${r.roas.toFixed(2)}`),
              td(num(r.clicks)),
              td(num(r.impressions)),
              td($c(r.cpc)),
            ]),
            ...(data.advertisingHistory.length === 0
              ? [[{ text: 'No data available', fontSize: 8, color: '#94A3B8', colSpan: 8, alignment: 'center' }, {}, {}, {}, {}, {}, {}, {}]]
              : []),
          ],
        },
        layout: dataLayout,
      },

      // ── 5 & 6. Sales Breakdown + Line Chart (new page) ────────────────────────
      {
        stack: [
          // 5. Donut charts
          ...sectionTitle('Sales Breakdown'),
          {
            columns: [
              {
                stack: [
                  { text: 'Average Order Value By Campaign Type', fontSize: 9, bold: true, color: '#374151', margin: [0, 0, 0, 8] },
                  {
                    columns: [
                      { svg: donutSvg(ctSegments, 120), width: 120 },
                      {
                        stack: [
                          { text: [{ text: '● ', color: '#E8A020', fontSize: 11 }, { text: `SP: ${$c(sp)} (${ctTotal > 0 ? ((sp / ctTotal) * 100).toFixed(0) : 0}%)`, fontSize: 8 }], margin: [0, 4, 0, 0] },
                          { text: [{ text: '● ', color: '#2563EB', fontSize: 11 }, { text: `SB: ${$c(sb)} (${ctTotal > 0 ? ((sb / ctTotal) * 100).toFixed(0) : 0}%)`, fontSize: 8 }], margin: [0, 4, 0, 0] },
                          { text: [{ text: '● ', color: '#16A34A', fontSize: 11 }, { text: `SD: ${$c(sd)} (${ctTotal > 0 ? ((sd / ctTotal) * 100).toFixed(0) : 0}%)`, fontSize: 8 }], margin: [0, 4, 0, 0] },
                        ],
                        margin: [10, 22, 0, 0],
                      },
                    ],
                  },
                ],
                width: '50%',
              },
              {
                stack: [
                  { text: 'Average Order Value By Keyword Match Types', fontSize: 9, bold: true, color: '#374151', margin: [0, 0, 0, 8] },
                  {
                    columns: [
                      { svg: donutSvg(mtSegments, 120), width: 120 },
                      {
                        stack: mtEntries.map(([k, v]) => ({
                          text: [
                            { text: '● ', color: mtColors[k] ?? '#94A3B8', fontSize: 11 },
                            { text: `${k}: ${$c(v)} (${mtTotal > 0 ? ((v / mtTotal) * 100).toFixed(0) : 0}%)`, fontSize: 8 },
                          ],
                          margin: [0, 4, 0, 0],
                        })),
                        margin: [10, 22, 0, 0],
                      },
                    ],
                  },
                ],
                width: '50%',
              },
            ],
            columnGap: 20,
            margin: [0, 0, 0, 10],
          },

          // 6. Line chart: 4-week trend
          ...sectionTitle('4-Week Trend: Attributed Sales vs Ad Spend'),
          ...(chartWeeks.length > 0
            ? [{ svg: lineChartSvg(chartWeeks, $c), width: 535, margin: [0, 0, 0, 0] }]
            : [{ text: 'No weekly data available for trend chart.', fontSize: 8, color: '#94A3B8', margin: [0, 8, 0, 0] }]
          ),
        ],
        pageBreak: 'before',
      },
    ],
  };
}

// ── Public: generate PDF buffer ───────────────────────────────────────────────
export async function generateWeeklyReportPdf(data: WeeklyReportData, userName: string): Promise<Buffer> {
  ensurePdfmake();
  const doc = pdfmakeLib.createPdf(buildDoc(data, userName));
  return doc.getBuffer() as Promise<Buffer>;
}

/** Renders any pdfmake document definition with the shared fonts (used by other PDF reports). */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function renderPdfDoc(doc: any): Promise<Buffer> {
  ensurePdfmake();
  return pdfmakeLib.createPdf(doc).getBuffer() as Promise<Buffer>;
}
