import { createRequire } from 'module';
import type { Pool, RowDataPacket } from 'mysql2/promise';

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

export type WeeklyReportData = {
  dateRange: string;
  prevDateRange: string;
  overall: WeeklyOverall;
  overallPrev: WeeklyOverall;
  advertising: WeeklyAdvertising;
  advertisingPrev: WeeklyAdvertising;
  overallHistory: Array<WeeklyOverall & { weekLabel: string }>;
  advertisingHistory: Array<WeeklyAdvertising & { weekLabel: string; acos: number; roas: number; cpc: number }>;
  campaignType: { sp: number; sb: number; sd: number };
  matchType: Record<string, number>;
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
const $c  = (n: number) => '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const num = (n: number) => n.toLocaleString('en-US');
const pct = (n: number) => n.toFixed(2) + '%';

function chg(
  curr: number, prev: number,
  fmt: 'currency' | 'number' | 'percent',
  lowerIsBetter = false,
): { text: string; color: string } {
  if (prev === 0) return { text: '—', color: '#94A3B8' };
  const diff    = curr - prev;
  const diffPct = (diff / Math.abs(prev)) * 100;
  const isGood  = lowerIsBetter ? diff <= 0 : diff >= 0;
  const arrow   = diff >= 0 ? '▲' : '▼';
  const absVal  = fmt === 'currency' ? $c(Math.abs(diff))
    : fmt === 'percent' ? pct(Math.abs(diff))
    : num(Math.abs(diff));
  return {
    text:  `${arrow} ${absVal}   ${diff >= 0 ? '+' : ''}${diffPct.toFixed(2)}%`,
    color: isGood ? '#16A34A' : '#DC2626',
  };
}

// ── SQL helpers ───────────────────────────────────────────────────────────────
async function qOverall(pool: Pool, mid: string, dStart: number, dEnd: number): Promise<WeeklyOverall> {
  const [rows] = await pool.query<RowDataPacket[]>(`
    SELECT
      COALESCE(SUM(ordered_product_sales),  0) AS ops,
      COALESCE(SUM(units_ordered),          0) AS uo,
      COALESCE(SUM(units_ordered_b2b),      0) AS uob2b,
      COALESCE(SUM(total_order_items),      0) AS toi,
      COALESCE(AVG(unit_session_percentage),0) AS usp,
      COALESCE(SUM(sessions),               0) AS sess,
      COALESCE(SUM(page_views),             0) AS pv
    FROM fba_sales_and_traffic_report
    WHERE marketplace_id = ?
      AND date >= DATE_SUB(CURDATE(), INTERVAL ? DAY)
      AND date <  DATE_SUB(CURDATE(), INTERVAL ? DAY)
  `, [mid, dStart, dEnd]).catch(() => [[]] as [RowDataPacket[]]);
  const r = (rows as RowDataPacket[])[0] ?? {};
  return {
    orderedProductSales:   Number(r['ops'])   || 0,
    unitsOrdered:          Number(r['uo'])    || 0,
    unitsOrderedB2b:       Number(r['uob2b']) || 0,
    totalOrderItems:       Number(r['toi'])   || 0,
    unitSessionPercentage: Number(r['usp'])   || 0,
    sessions:              Number(r['sess'])  || 0,
    pageViews:             Number(r['pv'])    || 0,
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
      SELECT cost, sales14d AS attributed_sales, clicks, impressions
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

async function qOverallHistory(pool: Pool, mid: string): Promise<Array<WeeklyOverall & { weekLabel: string }>> {
  const [rows] = await pool.query<RowDataPacket[]>(`
    SELECT
      YEARWEEK(date, 1)                          AS yw,
      DATE_FORMAT(MIN(date), '%m/%d/%Y')          AS ws,
      DATE_FORMAT(MAX(date), '%m/%d/%Y')          AS we,
      COALESCE(SUM(ordered_product_sales),  0)   AS ops,
      COALESCE(SUM(units_ordered),          0)   AS uo,
      COALESCE(SUM(units_ordered_b2b),      0)   AS uob2b,
      COALESCE(SUM(total_order_items),      0)   AS toi,
      COALESCE(AVG(unit_session_percentage),0)   AS usp,
      COALESCE(SUM(sessions),               0)   AS sess,
      COALESCE(SUM(page_views),             0)   AS pv
    FROM fba_sales_and_traffic_report
    WHERE marketplace_id = ?
      AND date >= DATE_SUB(CURDATE(), INTERVAL 42 DAY)
    GROUP BY YEARWEEK(date, 1)
    ORDER BY yw DESC
    LIMIT 6
  `, [mid]).catch(() => [[]] as [RowDataPacket[]]);
  return (rows as RowDataPacket[]).map(r => ({
    weekLabel:             `${String(r['ws'])} – ${String(r['we'])}`,
    orderedProductSales:   Number(r['ops'])   || 0,
    unitsOrdered:          Number(r['uo'])    || 0,
    unitsOrderedB2b:       Number(r['uob2b']) || 0,
    totalOrderItems:       Number(r['toi'])   || 0,
    unitSessionPercentage: Number(r['usp'])   || 0,
    sessions:              Number(r['sess'])  || 0,
    pageViews:             Number(r['pv'])    || 0,
  }));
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
             SUM(cost) AS cost, SUM(sales14d) AS attributed_sales,
             SUM(clicks) AS clicks, SUM(impressions) AS impressions
        FROM sp_campaigns_report
       WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 42 DAY)
       GROUP BY YEARWEEK(report_date,1)
      UNION ALL
      SELECT YEARWEEK(report_date,1), MIN(report_date), MAX(report_date),
             SUM(cost), SUM(sales), SUM(clicks), SUM(impressions)
        FROM sb_campaigns_report
       WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 42 DAY)
       GROUP BY YEARWEEK(report_date,1)
      UNION ALL
      SELECT YEARWEEK(report_date,1), MIN(report_date), MAX(report_date),
             SUM(cost), SUM(sales), SUM(clicks), SUM(impressions)
        FROM sd_campaigns_report
       WHERE marketplace_id = ? AND report_date >= DATE_SUB(CURDATE(), INTERVAL 42 DAY)
       GROUP BY YEARWEEK(report_date,1)
    ) _u
    GROUP BY yw
    ORDER BY yw DESC
    LIMIT 6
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
    run('sp_campaigns_report', 'sales14d'),
    run('sb_campaigns_report', 'sales'),
    run('sd_campaigns_report', 'sales'),
  ]);
  return { sp, sb, sd };
}

async function qMatchType(pool: Pool, mid: string): Promise<Record<string, number>> {
  try {
    const [rows] = await pool.query<RowDataPacket[]>(`
      SELECT UPPER(TRIM(match_type)) AS mt, SUM(sales14d) AS sales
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
    overallHistory, advertisingHistory,
    campaignType, matchType,
  ] = await Promise.all([
    qOverall(pool, marketplaceId, 7, 0),
    qOverall(pool, marketplaceId, 14, 7),
    qAdvertising(pool, marketplaceId, 7, 0),
    qAdvertising(pool, marketplaceId, 14, 7),
    qOverallHistory(pool, marketplaceId),
    qAdvertisingHistory(pool, marketplaceId),
    qCampaignType(pool, marketplaceId),
    qMatchType(pool, marketplaceId),
  ]);
  return { dateRange: dr.current, prevDateRange: dr.prev, overall, overallPrev, advertising, advertisingPrev, overallHistory, advertisingHistory, campaignType, matchType };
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
    steps.push('Review your top spending campaigns — pause keywords with high ACoS and no conversions.');
  else if (acos > 0 && acos < 15)
    steps.push('ACoS is excellent — consider increasing budgets on top-performing campaigns to scale sales.');
  if (salesDirection === 'down')
    steps.push('Sales declined this week — check for campaigns hitting budget caps or listing suppression issues.');
  if (roas > 0 && roas < 2)
    steps.push('ROAS is below 2x — focus budget on highest-converting keywords and pause poor performers.');
  const ctr = advertising.impressions > 0 ? advertising.clicks / advertising.impressions : 0;
  if (ctr > 0 && ctr < 0.002)
    steps.push('Click-through rate is low — consider refreshing ad creatives or reviewing keyword relevance.');
  if (steps.length === 0)
    steps.push('Campaigns are performing well — maintain current strategy and monitor weekly trends.');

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

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function metricCard(label: string, value: string, change: { text: string; color: string }): any {
  return {
    stack: [
      { text: label, fontSize: 7, bold: true, color: '#94A3B8', characterSpacing: 0.4, margin: [0, 0, 0, 5] },
      { text: value, fontSize: 17, bold: true, color: '#0F1923', margin: [0, 0, 0, 4] },
      { text: change.text, fontSize: 7.5, color: change.color },
    ],
  };
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function sectionTitle(text: string): any[] {
  return [
    { text, fontSize: 11, bold: true, color: '#1E293B', margin: [0, 18, 0, 3] },
    { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 535, y2: 0, lineWidth: 0.5, lineColor: '#CBD5E1' }], margin: [0, 0, 0, 8] },
  ];
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const metricLayout: any = {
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
const dataLayout: any = {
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
function th(text: string): any {
  return { text, fontSize: 7.5, bold: true, color: '#475569' };
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function td(text: string, align: 'left' | 'right' = 'right'): any {
  return { text, fontSize: 8, color: '#1E293B', alignment: align };
}

// ── PDF document builder ──────────────────────────────────────────────────────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildDoc(data: WeeklyReportData, userName: string): any {
  const { overall, overallPrev, advertising, advertisingPrev } = data;

  // Derived values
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

  const today = new Date().toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });

  return {
    pageSize:    'A4',
    pageMargins: [30, 40, 30, 40],
    defaultStyle: { font: 'Roboto', fontSize: 9, color: '#374151' },

    content: [
      // ── Header ──────────────────────────────────────────────────────────────
      {
        columns: [
          {
            stack: [
              { text: 'Amazon Weekly Sales Summary', fontSize: 18, bold: true, color: '#0F1923' },
              { text: `Last Week (${data.dateRange})`, fontSize: 10, color: '#64748B', margin: [0, 4, 0, 0] },
            ],
          },
          {
            stack: [
              { text: 'Bid Bison', fontSize: 14, bold: true, color: '#E8A020', alignment: 'right' },
              { text: `Created by: ${userName}`, fontSize: 8, color: '#94A3B8', alignment: 'right', margin: [0, 3, 0, 0] },
              { text: `Exported: ${today}`, fontSize: 8, color: '#94A3B8', alignment: 'right' },
            ],
          },
        ],
        margin: [0, 0, 0, 4],
      },
      { canvas: [{ type: 'line', x1: 0, y1: 0, x2: 535, y2: 0, lineWidth: 1, lineColor: '#E2E8F0' }], margin: [0, 0, 0, 0] },

      // ── Overall Performance ──────────────────────────────────────────────────
      ...sectionTitle('Overall Performance of Last Week'),
      {
        table: {
          widths: ['*', '*', '*', '*', '*'],
          body: [[
            metricCard('ORDERED PRODUCT SALES', $c(overall.orderedProductSales),
              chg(overall.orderedProductSales, overallPrev.orderedProductSales, 'currency')),
            metricCard('UNITS ORDERED', num(overall.unitsOrdered),
              chg(overall.unitsOrdered, overallPrev.unitsOrdered, 'number')),
            metricCard('TOTAL ORDER ITEMS', num(overall.totalOrderItems),
              chg(overall.totalOrderItems, overallPrev.totalOrderItems, 'number')),
            metricCard('TACOS', pct(tacos),
              chg(tacos, tacosPrev, 'percent', true)),
            metricCard('UNIT SESSION %', pct(overall.unitSessionPercentage),
              chg(overall.unitSessionPercentage, overallPrev.unitSessionPercentage, 'percent')),
          ]],
        },
        layout: metricLayout,
      },

      // ── Advertising Performance ──────────────────────────────────────────────
      ...sectionTitle('Advertising Performance of Last Week'),
      {
        table: {
          widths: ['*', '*', '*', '*', '*'],
          body: [[
            metricCard('ATTRIBUTED SALES', $c(advertising.attributedSales),
              chg(advertising.attributedSales, advertisingPrev.attributedSales, 'currency')),
            metricCard('COST', $c(advertising.cost),
              chg(advertising.cost, advertisingPrev.cost, 'currency', true)),
            metricCard('ACOS', pct(acos),
              chg(acos, acosPrev, 'percent', true)),
            metricCard('ROAS (14 DAY)', `$${roas.toFixed(2)}`,
              chg(roas, roasPrev, 'number')),
            metricCard('CPC', $c(cpc),
              chg(cpc, cpcPrev, 'currency', true)),
          ]],
        },
        layout: metricLayout,
      },

      // ── Overall Performance by Week (history table) ──────────────────────────
      ...sectionTitle('Overall Performance by Week'),
      {
        table: {
          headerRows: 1,
          widths: [90, 70, 60, 55, 55, 55, 65],
          body: [
            [
              th('Report Date'), th('Ordered Product Sales'), th('Total Order Items'),
              th('Units Ordered B2B'), th('Sessions'), th('Page Views'), th('Unit Session %'),
            ],
            ...data.overallHistory.map(r => [
              td(r.weekLabel, 'left'),
              td($c(r.orderedProductSales)),
              td(num(r.totalOrderItems)),
              td(num(r.unitsOrderedB2b)),
              td(num(r.sessions)),
              td(num(r.pageViews)),
              td(pct(r.unitSessionPercentage)),
            ]),
            ...(data.overallHistory.length === 0
              ? [[{ text: 'No data available', fontSize: 8, color: '#94A3B8', colSpan: 7, alignment: 'center' }, {}, {}, {}, {}, {}, {}]]
              : []),
          ],
        },
        layout: dataLayout,
      },

      // ── Advertising Performance by Week (history table) ──────────────────────
      ...sectionTitle('Advertising Performance by Week'),
      {
        table: {
          headerRows: 1,
          widths: [90, 65, 55, 45, 55, 48, 60, 42],
          body: [
            [
              th('Report Date'), th('Attributed Sales'), th('Cost'), th('ACoS'),
              th('RoAS (14 day)'), th('Clicks'), th('Impressions'), th('CPC'),
            ],
            ...data.advertisingHistory.map(r => [
              td(r.weekLabel, 'left'),
              td($c(r.attributedSales)),
              td($c(r.cost)),
              td(pct(r.acos)),
              td(`$${r.roas.toFixed(2)}`),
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

      // ── Charts row (forced onto its own page to prevent mid-column splits) ─────
      {
        stack: [
          ...sectionTitle('Sales Breakdown'),
          {
            columns: [
              // Campaign type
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
              // Match type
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
