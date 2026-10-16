/**
 * bmate-tools.service.ts
 *
 * What B Mate can look at and what it can change, for ONE seller account and marketplace.
 *
 *   READ tools run straight away and return compact JSON with real numbers from the account.
 *   WRITE tools never touch Amazon when the model calls them: `prepare` checks the request
 *   against the account and writes a plain-words summary; the change runs only when an admin
 *   presses Confirm (`execute`). They go through the same services as the app's own screens,
 *   so History, logs and local copies behave exactly as if the change were made by hand.
 *
 * UNITS: money is the marketplace's own currency; ACoS is a percent.
 */

import type { RowDataPacket } from 'mysql2/promise';
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { advertisingService } from './advertising.service.js';
import { autopilotInsightsService } from './autopilot-insights.service.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { rulePresetService } from './rule-preset.service.js';
import { changeUndoService } from './change-undo.service.js';
import { flattenBuckets } from './autopilot.service.js';
import { currencySymbolFor, getMarketplaceById } from '../utils/marketplace.data.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { describeForTool } from './bmate-describe.js';

export interface ToolContext {
  userId: string;
  dbName: string;
  marketplaceId: string;
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  /** read = look up now; write = propose a change; ask = put a choice in front of the admin. */
  kind: 'read' | 'write' | 'ask';
}

const DAY = 86_400_000;
const ymd = (d: Date): string => d.toISOString().slice(0, 10);
const r2 = (n: number): number => Math.round(n * 100) / 100;
const yesterday = (): string => ymd(new Date(Date.now() - DAY));
const daysAgo = (n: number): string => ymd(new Date(Date.now() - n * DAY));
const clampInt = (v: unknown, lo: number, hi: number, dflt: number): number => {
  const n = Math.floor(Number(v));
  return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : dflt;
};
const acos = (spend: number, sales: number): number | null => (sales > 0 ? r2((spend / sales) * 100) : null);
const marks = (n: number): string => new Array(n).fill('?').join(',');

/** A refusal the model should read and explain, not an error. */
export class ToolRefused extends Error {}

// ─── definitions ─────────────────────────────────────────────────────────────

const daysParam = { type: 'integer', minimum: 1, maximum: 90, description: 'How many days back, ending yesterday. Default 30.' };

export const BMATE_TOOLS: ToolDef[] = [
  {
    kind: 'ask', name: 'ask_admin',
    description: 'Ask the admin ONE question with 2 to 4 clickable options. Use this instead of writing a question in your reply whenever you need the admin to choose or confirm something (which campaign, how much, which match type, yes or no). Build the options from the account data. The admin can also type their own answer. After calling this, stop and wait for the answer.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'Short and clear, ending with a question mark.' },
        options: {
          type: 'array', minItems: 2, maxItems: 4,
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: '1 to 6 words.' },
              description: { type: 'string', description: 'Optional: what choosing this means, with the key number.' },
            },
            required: ['label'], additionalProperties: false,
          },
        },
        multi_select: { type: 'boolean', description: 'True when the admin may pick more than one.' },
      },
      required: ['question', 'options'], additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'account_overview',
    description: 'The account at a glance: seller name, plan status, connected marketplaces, total store sales in the last 30 days, ad KPIs (this month, last 30 days vs the 30 before), Autopilot status and AI strategies. Call this first when you need context.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    kind: 'read', name: 'list_campaigns',
    description: 'Campaigns with their numbers over a period. Use to find best or worst campaigns, or a campaign id by name.',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam,
        sort_by: { type: 'string', enum: ['spend', 'sales', 'acos', 'orders', 'roas'], description: 'Default spend.' },
        order: { type: 'string', enum: ['desc', 'asc'] },
        name_contains: { type: 'string' },
        ad_type: { type: 'string', enum: ['SP', 'SB', 'SD'] },
        state: { type: 'string', enum: ['ENABLED', 'PAUSED'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_keywords',
    description: 'Sponsored Products keywords and targets with their current bid and numbers. Filter by campaign, text, or only those with spend but no sales. Returns keyword_id needed for bid changes.',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam,
        campaign_id: { type: 'string' },
        text_contains: { type: 'string' },
        only_no_sales: { type: 'boolean', description: 'Only keywords that spent money without a sale.' },
        sort_by: { type: 'string', enum: ['spend', 'sales', 'acos', 'orders', 'clicks'] },
        order: { type: 'string', enum: ['desc', 'asc'] },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_search_terms',
    description: 'What shoppers actually searched (Sponsored Products), with spend and sales. Use only_no_sales for wasted spend.',
    parameters: {
      type: 'object',
      properties: {
        days: daysParam,
        only_no_sales: { type: 'boolean' },
        campaign_id: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_products',
    description: 'Advertised products (ASIN, name, SKU) with ad spend and ad sales. Use to pick products for a new campaign.',
    parameters: {
      type: 'object',
      properties: { days: daysParam, name_contains: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_ad_groups',
    description: 'Ad groups of one campaign, with ids. Needed before adding keywords or negatives.',
    parameters: { type: 'object', properties: { campaign_id: { type: 'string' } }, required: ['campaign_id'], additionalProperties: false },
  },
  {
    kind: 'read', name: 'recent_changes',
    description: 'The latest changes made to this account (by the seller, rules, Autopilot), newest first.',
    parameters: { type: 'object', properties: { limit: { type: 'integer', minimum: 1, maximum: 30 } }, additionalProperties: false },
  },
  // ── changes: each one only PROPOSES; the admin confirms on screen ──────────
  {
    kind: 'write', name: 'change_keyword_bids',
    description: 'Propose new bids for keywords or targets (by keyword_id from list_keywords). Creates a confirmation card; nothing changes until the admin confirms.',
    parameters: {
      type: 'object',
      properties: {
        updates: {
          type: 'array', minItems: 1, maxItems: 100,
          items: {
            type: 'object',
            properties: { keyword_id: { type: 'string' }, new_bid: { type: 'number' } },
            required: ['keyword_id', 'new_bid'], additionalProperties: false,
          },
        },
        reason: { type: 'string', description: 'One sentence: why.' },
      },
      required: ['updates'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'pause_or_enable_keywords',
    description: 'Propose pausing or turning on keywords or targets. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        keyword_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
        state: { type: 'string', enum: ['PAUSED', 'ENABLED'] },
        reason: { type: 'string' },
      },
      required: ['keyword_ids', 'state'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_campaign',
    description: 'Propose a new daily budget and/or pausing/enabling a campaign. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        daily_budget: { type: 'number' },
        state: { type: 'string', enum: ['PAUSED', 'ENABLED'] },
        reason: { type: 'string' },
      },
      required: ['campaign_id'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'create_sp_campaign',
    description: 'Propose a new Sponsored Products campaign with one ad group. MANUAL needs keywords; AUTO needs none. Products are ASINs from list_products. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_name: { type: 'string' },
        daily_budget: { type: 'number' },
        targeting_type: { type: 'string', enum: ['MANUAL', 'AUTO'] },
        default_bid: { type: 'number' },
        asins: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 },
        keywords: {
          type: 'array', maxItems: 200,
          items: {
            type: 'object',
            properties: {
              text: { type: 'string' },
              match_type: { type: 'string', enum: ['EXACT', 'PHRASE', 'BROAD'] },
              bid: { type: 'number' },
            },
            required: ['text', 'match_type'], additionalProperties: false,
          },
        },
        negative_keywords: { type: 'array', items: { type: 'string' }, maxItems: 200 },
      },
      required: ['campaign_name', 'daily_budget', 'targeting_type', 'default_bid', 'asins'],
      additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'add_keywords',
    description: 'Propose adding keywords to an existing Sponsored Products ad group. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        ad_group_id: { type: 'string' },
        keywords: {
          type: 'array', minItems: 1, maxItems: 200,
          items: {
            type: 'object',
            properties: { text: { type: 'string' }, match_type: { type: 'string', enum: ['EXACT', 'PHRASE', 'BROAD'] }, bid: { type: 'number' } },
            required: ['text', 'match_type', 'bid'], additionalProperties: false,
          },
        },
      },
      required: ['campaign_id', 'ad_group_id', 'keywords'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'add_negative_keywords',
    description: 'Propose blocking search terms as negative keywords in a Sponsored Products ad group. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        ad_group_id: { type: 'string' },
        terms: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
        match_type: { type: 'string', enum: ['NEGATIVE_EXACT', 'NEGATIVE_PHRASE'] },
      },
      required: ['campaign_id', 'ad_group_id', 'terms', 'match_type'], additionalProperties: false,
    },
  },
];

export const toolKind = (name: string): 'read' | 'write' | 'ask' | null => BMATE_TOOLS.find((t) => t.name === name)?.kind ?? null;

/** The question card's content, cleaned: 2 to 4 options with short labels. Pure, for the tests. */
export function cleanQuestion(a: Record<string, unknown>): { question: string; options: Array<{ label: string; description: string | null }>; multi_select: boolean } {
  const question = String(a['question'] ?? '').trim().slice(0, 300);
  const seen = new Set<string>();
  const options = ((a['options'] as Array<Record<string, unknown>>) ?? [])
    .map((o) => ({ label: String(o?.['label'] ?? '').trim().slice(0, 80), description: o?.['description'] ? String(o['description']).trim().slice(0, 200) : null }))
    .filter((o) => o.label && !seen.has(o.label.toLowerCase()) && seen.add(o.label.toLowerCase()))
    .slice(0, 4);
  if (!question || options.length < 2) throw new ToolRefused('A question needs text and at least 2 different options.');
  return { question, options, multi_select: a['multi_select'] === true };
}

// ─── shared lookups ──────────────────────────────────────────────────────────

async function campaignTotals(ctx: ToolContext, from: string, to: string) {
  const b = await advertisingRepository.getCampaignMetricsSnapshot(ctx.dbName, ctx.marketplaceId, from, to);
  return { flat: flattenBuckets(b) };
}

async function targetMeta(ctx: ToolContext, ids: string[]): Promise<Map<string, RowDataPacket>> {
  const out = new Map<string, RowDataPacket>();
  if (!ids.length) return out;
  const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
    `SELECT keyword_id, keyword, targeting, match_type, targeting_type, keyword_bid, ad_keyword_status,
            campaign_id, campaign_name, ad_group_id, ad_group_name, campaign_type
       FROM all_targeting_list
      WHERE marketplace_id = ? AND keyword_id IN (${marks(ids.length)})
      ORDER BY updated_at ASC`,
    [ctx.marketplaceId, ...ids],
  );
  for (const r of rows as RowDataPacket[]) out.set(String(r['keyword_id']), r);
  return out;
}

const labelOf = (m: RowDataPacket | undefined, id: string): string =>
  String(m?.['keyword'] || m?.['targeting'] || id);

// ─── read tools ──────────────────────────────────────────────────────────────

export const bmateReadTools: Record<string, (ctx: ToolContext, a: Record<string, unknown>) => Promise<unknown>> = {
  async account_overview(ctx) {
    const { userRepository } = await import('../repositories/user.repository.js');
    const [user, kpis, settings, strategies, creds] = await Promise.all([
      userRepository.findById(ctx.userId),
      autopilotInsightsService.kpis(ctx.dbName, ctx.marketplaceId).catch(() => null),
      autopilotRepository.getSettings(ctx.dbName, ctx.marketplaceId).catch(() => null),
      rulePresetService.listActiveStrategies(ctx.userId, ctx.marketplaceId).catch(() => ({ records: [] as unknown[] })),
      getTenantPool(ctx.dbName).query<RowDataPacket[]>(
        `SELECT DISTINCT marketplace_id FROM user_credentials WHERE credential_type = 'Advertising-API' AND deleted_at IS NULL`,
      ).then(([r]) => r as RowDataPacket[]).catch(() => [] as RowDataPacket[]),
    ]);
    const u = (user ?? {}) as Record<string, unknown>;
    const recs = (strategies.records ?? []) as Array<Record<string, unknown>>;
    return {
      seller: { name: u['name'] ?? null, seller_name: u['seller_name'] ?? null, email: u['email'] ?? null, plan_status: u['stripe_status'] ?? null },
      marketplace: { id: ctx.marketplaceId, name: getMarketplaceById(ctx.marketplaceId)?.name ?? null, currency: currencySymbolFor(ctx.marketplaceId) },
      connected_marketplaces: creds.map((r) => ({ id: r['marketplace_id'], name: getMarketplaceById(String(r["marketplace_id"]))?.name ?? null })),
      store_sales_30d: u['sales_30d'] != null ? Number(u['sales_30d']) : null,
      store_sales_note: 'Total order sales of the seller\'s best marketplace over 30 days (all sales, not only ads).',
      ads: kpis,
      autopilot: settings ? { mode: settings.mode, paused: settings.paused_at != null, target_acos: settings.target_acos, monthly_budget_cap: settings.monthly_budget_cap } : { mode: 'off' },
      ai_strategies: {
        active: recs.filter((r) => r['rule_status'] === 'ACTIVE').length,
        total: recs.length,
        names: recs.slice(0, 10).map((r) => `${r['name']} (${r['rule_status'] === 'ACTIVE' ? 'on' : 'paused'})`),
      },
    };
  },

  async list_campaigns(ctx, a) {
    const days = clampInt(a['days'], 1, 90, 30);
    const { flat } = await campaignTotals(ctx, daysAgo(days), yesterday());
    const meta = await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId });
    const metaById = new Map<string, RowDataPacket>();
    for (const m of meta) if (!metaById.has(String(m['campaign_id']))) metaById.set(String(m['campaign_id']), m);
    const typeOf = (t: string): string => (t.includes('BRAND') ? 'SB' : t.includes('DISPLAY') ? 'SD' : 'SP');
    let rows = [...metaById.values()]
      .filter((m) => String(m['state'] ?? '').toUpperCase() !== 'ARCHIVED')
      .map((m) => {
        const k = flat.get(String(m['campaign_id']))?.kpi;
        const spend = r2(k?.spend ?? 0), sales = r2(k?.sales ?? 0);
        return {
          campaign_id: String(m['campaign_id']), name: String(m['campaign_name'] ?? ''),
          ad_type: typeOf(String(m['ad_type'] ?? '')), state: String(m['state'] ?? '').toUpperCase(),
          targeting: m['targeting_settings'] ?? null, daily_budget: m['budget_amount'] == null ? null : Number(m['budget_amount']),
          spend, sales, orders: Math.round(k?.orders ?? 0), clicks: Math.round(k?.clicks ?? 0),
          acos: acos(spend, sales), roas: spend > 0 ? r2(sales / spend) : null,
        };
      });
    const nc = String(a['name_contains'] ?? '').toLowerCase();
    if (nc) rows = rows.filter((r) => r.name.toLowerCase().includes(nc));
    if (a['ad_type']) rows = rows.filter((r) => r.ad_type === a['ad_type']);
    if (a['state']) rows = rows.filter((r) => r.state === a['state']);
    const by = String(a['sort_by'] ?? 'spend') as 'spend' | 'sales' | 'acos' | 'orders' | 'roas';
    const dir = a['order'] === 'asc' ? 1 : -1;
    rows.sort((x, y) => ((x[by] ?? (dir > 0 ? Infinity : -Infinity)) as number) > ((y[by] ?? (dir > 0 ? Infinity : -Infinity)) as number) ? dir : -dir);
    return { period: `${daysAgo(days)} to ${yesterday()}`, currency: currencySymbolFor(ctx.marketplaceId), total_matching: rows.length, campaigns: rows.slice(0, clampInt(a['limit'], 1, 50, 15)) };
  },

  async list_keywords(ctx, a) {
    const days = clampInt(a['days'], 1, 90, 30);
    const by = String(a['sort_by'] ?? 'spend');
    const col: Record<string, string> = { spend: 'spend', sales: 'sales', orders: 'orders', clicks: 'clicks', acos: 'acos_v' };
    const where = ['marketplace_id = ?', 'report_date BETWEEN ? AND ?'];
    const params: unknown[] = [ctx.marketplaceId, daysAgo(days), yesterday()];
    if (a['campaign_id']) { where.push('campaign_id = ?'); params.push(String(a['campaign_id'])); }
    const having = a['only_no_sales'] ? 'HAVING spend > 0 AND sales = 0' : '';
    const textFilter = String(a['text_contains'] ?? '').trim();
    const limit = clampInt(a['limit'], 1, 50, 20);
    const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT keyword_id, SUM(cost) AS spend, SUM(sales7d) AS sales, SUM(purchases7d) AS orders, SUM(clicks) AS clicks,
              CASE WHEN SUM(sales7d) > 0 THEN SUM(cost) / SUM(sales7d) * 100 ELSE 999999 END AS acos_v
         FROM sp_targeting_report
        WHERE ${where.join(' AND ')}
        GROUP BY keyword_id ${having}
        ORDER BY ${col[by] ?? 'spend'} ${a['order'] === 'asc' ? 'ASC' : 'DESC'}
        LIMIT ?`,
      [...params, textFilter ? 2000 : limit],
    );
    const ids = (rows as RowDataPacket[]).map((r) => String(r['keyword_id']));
    const meta = await targetMeta(ctx, ids);
    let out = (rows as RowDataPacket[]).map((r) => {
      const m = meta.get(String(r['keyword_id']));
      const spend = r2(Number(r['spend'] ?? 0)), sales = r2(Number(r['sales'] ?? 0));
      return {
        keyword_id: String(r['keyword_id']), text: labelOf(m, String(r['keyword_id'])),
        match_type: m?.['match_type'] ?? null, current_bid: m?.['keyword_bid'] == null ? null : Number(m['keyword_bid']),
        state: m?.['ad_keyword_status'] ?? null, campaign: m?.['campaign_name'] ?? null, campaign_id: m?.['campaign_id'] ?? null,
        ad_group_id: m?.['ad_group_id'] ?? null,
        spend, sales, orders: Number(r['orders'] ?? 0), clicks: Number(r['clicks'] ?? 0), acos: acos(spend, sales),
      };
    });
    if (textFilter) out = out.filter((k) => k.text.toLowerCase().includes(textFilter.toLowerCase())).slice(0, limit);
    return { period: `${daysAgo(days)} to ${yesterday()}`, currency: currencySymbolFor(ctx.marketplaceId), keywords: out };
  },

  async list_search_terms(ctx, a) {
    const days = clampInt(a['days'], 1, 90, 30);
    const where = ['marketplace_id = ?', 'report_date BETWEEN ? AND ?'];
    const params: unknown[] = [ctx.marketplaceId, daysAgo(days), yesterday()];
    if (a['campaign_id']) { where.push('campaign_id = ?'); params.push(String(a['campaign_id'])); }
    const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT LOWER(search_term) AS term, SUM(cost) AS spend, SUM(sales7d) AS sales, SUM(purchases7d) AS orders, SUM(clicks) AS clicks,
              MAX(campaign_id) AS campaign_id
         FROM sp_search_term_report
        WHERE ${where.join(' AND ')}
        GROUP BY LOWER(search_term) ${a['only_no_sales'] ? 'HAVING spend > 0 AND sales = 0' : ''}
        ORDER BY spend DESC LIMIT ?`,
      [...params, clampInt(a['limit'], 1, 50, 20)],
    );
    return {
      period: `${daysAgo(days)} to ${yesterday()}`, currency: currencySymbolFor(ctx.marketplaceId),
      search_terms: (rows as RowDataPacket[]).map((r) => {
        const spend = r2(Number(r['spend'] ?? 0)), sales = r2(Number(r['sales'] ?? 0));
        return { term: r['term'], spend, sales, orders: Number(r['orders'] ?? 0), clicks: Number(r['clicks'] ?? 0), acos: acos(spend, sales), campaign_id: r['campaign_id'] };
      }),
    };
  },

  async list_products(ctx, a) {
    const days = clampInt(a['days'], 1, 90, 30);
    const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT UPPER(advertised_asin) AS asin, MAX(advertised_sku) AS sku, SUM(cost) AS spend, SUM(sales7d) AS sales, SUM(purchases7d) AS orders
         FROM sp_advertised_product_report
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND advertised_asin IS NOT NULL AND advertised_asin <> ''
        GROUP BY UPPER(advertised_asin) ORDER BY sales DESC LIMIT 300`,
      [ctx.marketplaceId, daysAgo(days), yesterday()],
    );
    const list = rows as RowDataPacket[];
    const titles = new Map<string, string>();
    if (list.length) {
      const [t] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
        `SELECT UPPER(asin1) AS asin, MAX(item_name) AS title FROM product_report_data
          WHERE marketplace_id = ? AND asin1 IN (${marks(list.length)}) GROUP BY UPPER(asin1)`,
        [ctx.marketplaceId, ...list.map((r) => String(r['asin']))],
      );
      for (const r of t as RowDataPacket[]) if (r['title']) titles.set(String(r['asin']), String(r['title']));
    }
    let out = list.map((r) => {
      const spend = r2(Number(r['spend'] ?? 0)), sales = r2(Number(r['sales'] ?? 0));
      return { asin: String(r['asin']), sku: r['sku'] ?? null, name: titles.get(String(r['asin']))?.slice(0, 120) ?? null, ad_spend: spend, ad_sales: sales, orders: Number(r['orders'] ?? 0), acos: acos(spend, sales) };
    });
    const nc = String(a['name_contains'] ?? '').toLowerCase();
    if (nc) out = out.filter((p) => (p.name ?? '').toLowerCase().includes(nc) || p.asin.toLowerCase().includes(nc));
    return { period: `${daysAgo(days)} to ${yesterday()}`, currency: currencySymbolFor(ctx.marketplaceId), products: out.slice(0, clampInt(a['limit'], 1, 50, 20)) };
  },

  async list_ad_groups(ctx, a) {
    const cid = String(a['campaign_id'] ?? '');
    const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT ad_group_id, MAX(ad_group_name) AS name, COUNT(*) AS targets
         FROM all_targeting_list WHERE marketplace_id = ? AND campaign_id = ? AND ad_group_id IS NOT NULL
        GROUP BY ad_group_id`,
      [ctx.marketplaceId, cid],
    );
    return { campaign_id: cid, ad_groups: (rows as RowDataPacket[]).map((r) => ({ ad_group_id: String(r['ad_group_id']), name: r['name'], keywords_and_targets: Number(r['targets']) })) };
  },

  async recent_changes(ctx, a) {
    const page = await changeUndoService.list(ctx.dbName, { marketplaceId: ctx.marketplaceId, who: 'all', since: null, search: '', page: 1 });
    return {
      changes: page.items.slice(0, clampInt(a['limit'], 1, 30, 15)).map((i) => describeForTool(i, page.currency)),
    };
  },
};

// ─── write tools: prepare (check + summary) and execute ──────────────────────

export interface Prepared { summary: string; args: Record<string, unknown> }

function minBid(ctx: ToolContext): number { return getBidLimits(ctx.marketplaceId).minBid ?? 0.02; }
function money(ctx: ToolContext, n: number): string { return `${currencySymbolFor(ctx.marketplaceId)}${Number(n).toFixed(2)}`; }

export const bmateWriteTools: Record<string, {
  prepare: (ctx: ToolContext, a: Record<string, unknown>) => Promise<Prepared>;
  execute: (ctx: ToolContext, a: Record<string, unknown>) => Promise<unknown>;
}> = {
  change_keyword_bids: {
    async prepare(ctx, a) {
      const ups = (a['updates'] as Array<{ keyword_id: string; new_bid: number }>) ?? [];
      const meta = await targetMeta(ctx, ups.map((u) => String(u.keyword_id)));
      const lines: string[] = [];
      const clean: Array<Record<string, unknown>> = [];
      for (const u of ups) {
        const m = meta.get(String(u.keyword_id));
        if (!m) throw new ToolRefused(`Keyword ${u.keyword_id} was not found in this account. Use list_keywords to get real ids.`);
        const bid = r2(Number(u.new_bid));
        if (!(bid >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
        const old = m['keyword_bid'] == null ? null : Number(m['keyword_bid']);
        if (old != null && bid > old * 5 && bid - old > 1) throw new ToolRefused(`${money(ctx, bid)} is more than 5 times the current ${money(ctx, old)} bid for "${labelOf(m, u.keyword_id)}". Ask the admin to confirm such a big jump in chat first, then use a smaller step.`);
        clean.push({ keyword_id: String(u.keyword_id), bid, campaign_type: m['campaign_type'] ?? 'SPONSORED_PRODUCTS', targeting_type: /TARGETING_EXPRESSION/i.test(`${m['match_type'] ?? ''} ${m['targeting_type'] ?? ''}`) ? 'TARGETING_EXPRESSION' : undefined });
        lines.push(`"${labelOf(m, u.keyword_id)}" (${m['campaign_name'] ?? 'campaign'}): ${old == null ? '?' : money(ctx, old)} -> ${money(ctx, bid)}`);
      }
      return { summary: `Change ${clean.length} bid(s):\n${lines.join('\n')}`, args: { updates: clean } };
    },
    async execute(ctx, a) {
      return advertisingService.updateKeywordBids(ctx.userId, { marketplace_id: ctx.marketplaceId, updates: a['updates'] as never });
    },
  },

  pause_or_enable_keywords: {
    async prepare(ctx, a) {
      const ids = ((a['keyword_ids'] as string[]) ?? []).map(String);
      const state = a['state'] === 'ENABLED' ? 'ENABLED' : 'PAUSED';
      const meta = await targetMeta(ctx, ids);
      const lines: string[] = [];
      const clean: Array<Record<string, unknown>> = [];
      for (const id of ids) {
        const m = meta.get(id);
        if (!m) throw new ToolRefused(`Keyword ${id} was not found in this account.`);
        clean.push({ keyword_id: id, state, campaign_type: m['campaign_type'] ?? 'SPONSORED_PRODUCTS', targeting_type: /TARGETING_EXPRESSION/i.test(`${m['match_type'] ?? ''} ${m['targeting_type'] ?? ''}`) ? 'TARGETING_EXPRESSION' : undefined });
        lines.push(`"${labelOf(m, id)}" (${m['campaign_name'] ?? 'campaign'})`);
      }
      return { summary: `${state === 'PAUSED' ? 'Pause' : 'Turn on'} ${clean.length} keyword(s):\n${lines.join('\n')}`, args: { updates: clean } };
    },
    async execute(ctx, a) {
      return advertisingService.updateKeywordStates(ctx.userId, { marketplace_id: ctx.marketplaceId, updates: a['updates'] as never });
    },
  },

  change_campaign: {
    async prepare(ctx, a) {
      const cid = String(a['campaign_id'] ?? '');
      const meta = (await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }))
        .find((m) => String(m['campaign_id']) === cid);
      if (!meta) throw new ToolRefused(`Campaign ${cid} was not found in this account. Use list_campaigns to get real ids.`);
      const parts: string[] = [];
      const item: Record<string, unknown> = { campaign_id: cid };
      if (a['daily_budget'] != null) {
        const b = r2(Number(a['daily_budget']));
        if (!(b >= 1)) throw new ToolRefused('A daily budget must be at least 1.');
        item['budget'] = b;
        parts.push(`daily budget ${meta['budget_amount'] == null ? '?' : money(ctx, Number(meta['budget_amount']))} -> ${money(ctx, b)}`);
      }
      if (a['state']) { item['state'] = a['state']; parts.push(a['state'] === 'PAUSED' ? 'pause it' : 'turn it on'); }
      if (!parts.length) throw new ToolRefused('Say what to change: daily_budget and/or state.');
      return { summary: `Campaign "${meta['campaign_name']}": ${parts.join(', ')}`, args: { campaigns: [item] } };
    },
    async execute(ctx, a) {
      return advertisingService.bulkUpdateCampaigns(ctx.userId, { marketplace_id: ctx.marketplaceId, campaigns: a['campaigns'] as never });
    },
  },

  create_sp_campaign: {
    async prepare(ctx, a) {
      const name = String(a['campaign_name'] ?? '').trim();
      if (!name) throw new ToolRefused('The campaign needs a name.');
      const budget = r2(Number(a['daily_budget']));
      if (!(budget >= 1)) throw new ToolRefused('The daily budget must be at least 1.');
      const bid = r2(Number(a['default_bid']));
      if (!(bid >= minBid(ctx))) throw new ToolRefused(`The default bid cannot be below ${money(ctx, minBid(ctx))}.`);
      const targeting = a['targeting_type'] === 'AUTO' ? 'AUTO' : 'MANUAL';
      const asins = [...new Set(((a['asins'] as string[]) ?? []).map((x) => String(x).trim().toUpperCase()))];
      const keywords = ((a['keywords'] as Array<{ text: string; match_type: string; bid?: number }>) ?? [])
        .filter((k) => String(k.text ?? '').trim());
      if (targeting === 'MANUAL' && !keywords.length) throw new ToolRefused('A manual campaign needs keywords. Ask the admin which keywords to target, or make it AUTO.');
      // SP product ads need the seller's SKU; find it from the account's own reports.
      const pool = getTenantPool(ctx.dbName);
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT UPPER(asin) AS asin, MAX(sku) AS sku FROM (
           SELECT advertised_asin AS asin, advertised_sku AS sku FROM sp_advertised_product_report WHERE marketplace_id = ? AND advertised_asin IN (${marks(asins.length)})
           UNION ALL SELECT asin1, seller_sku FROM product_report_data WHERE marketplace_id = ? AND asin1 IN (${marks(asins.length)})
         ) x WHERE sku IS NOT NULL AND sku <> '' GROUP BY UPPER(asin)`,
        [ctx.marketplaceId, ...asins, ctx.marketplaceId, ...asins],
      );
      const skuOf = new Map((rows as RowDataPacket[]).map((r) => [String(r['asin']), String(r['sku'])]));
      const missing = asins.filter((x) => !skuOf.has(x));
      if (missing.length) throw new ToolRefused(`No SKU found in this account for ${missing.join(', ')}. Use list_products to pick products this seller sells.`);
      const negs = ((a['negative_keywords'] as string[]) ?? []).map((t) => String(t).trim()).filter(Boolean);
      const summary = [
        `Create Sponsored Products campaign "${name}" (${targeting === 'AUTO' ? 'automatic' : 'manual'} targeting)`,
        `Daily budget ${money(ctx, budget)}, default bid ${money(ctx, bid)}`,
        `Products: ${asins.join(', ')}`,
        ...(keywords.length ? [`Keywords (${keywords.length}): ${keywords.slice(0, 15).map((k) => `"${k.text}" ${k.match_type.toLowerCase()} ${money(ctx, k.bid ?? bid)}`).join(', ')}${keywords.length > 15 ? ', ...' : ''}`] : []),
        ...(negs.length ? [`Negative keywords: ${negs.slice(0, 15).join(', ')}${negs.length > 15 ? ', ...' : ''}`] : []),
      ].join('\n');
      return {
        summary,
        args: {
          campaign_data: { name, daily_budget: budget, campaign_ad_type: 'SP', targeting_type: targeting, state: 'ENABLED' },
          ad_groups_data: [{
            name: `${name} - Ad Group`,
            default_bid: bid,
            product_ads: asins.map((x) => ({ asin: x, sku: skuOf.get(x) })),
            keyword_targeting: keywords.map((k) => ({ keyword: k.text.trim(), match_type: k.match_type, bid: r2(Number(k.bid ?? bid)) })),
            negative_keyword_targeting: negs.map((t) => ({ keyword_text: t, match_type: 'NEGATIVE_EXACT' })),
          }],
        },
      };
    },
    async execute(ctx, a) {
      return advertisingService.createCampaign(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never);
    },
  },

  add_keywords: {
    async prepare(ctx, a) {
      const cid = String(a['campaign_id']), agid = String(a['ad_group_id']);
      const kws = (a['keywords'] as Array<{ text: string; match_type: string; bid: number }>) ?? [];
      for (const k of kws) if (!(Number(k.bid) >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
      return {
        summary: `Add ${kws.length} keyword(s) to ad group ${agid}:\n${kws.map((k) => `"${k.text}" ${k.match_type.toLowerCase()} at ${money(ctx, k.bid)}`).join('\n')}`,
        args: { keywords: kws.map((k) => ({ campaign_id: cid, ad_group_id: agid, keyword_text: k.text.trim(), match_type: k.match_type, bid: r2(Number(k.bid)), state: 'ENABLED' })) },
      };
    },
    async execute(ctx, a) {
      return advertisingService.createKeywords(ctx.userId, { marketplace_id: ctx.marketplaceId, keywords: a['keywords'] as never });
    },
  },

  add_negative_keywords: {
    async prepare(ctx, a) {
      const cid = String(a['campaign_id']), agid = String(a['ad_group_id']);
      const terms = ((a['terms'] as string[]) ?? []).map((t) => String(t).trim()).filter(Boolean);
      const mt = a['match_type'] === 'NEGATIVE_PHRASE' ? 'NEGATIVE_PHRASE' : 'NEGATIVE_EXACT';
      return {
        summary: `Block ${terms.length} search term(s) (${mt === 'NEGATIVE_EXACT' ? 'exact' : 'phrase'}) in ad group ${agid}:\n${terms.join(', ')}`,
        args: { negative_keywords: terms.map((t) => ({ campaign_id: cid, ad_group_id: agid, keyword_text: t, match_type: mt })) },
      };
    },
    async execute(ctx, a) {
      return advertisingService.createNegativeKeywords(ctx.userId, { marketplace_id: ctx.marketplaceId, negative_keywords: a['negative_keywords'] as never });
    },
  },
};

/** How a finished change went, from the app's own mutation summary, in one line. */
export function outcomeLine(result: unknown): { ok: boolean; text: string } {
  const r = (result ?? {}) as { affected_count?: number; failed_count?: number; actions?: Array<{ status?: string; error?: string | null }> };
  const failed = Number(r.failed_count ?? (r.actions ?? []).filter((x) => x.status === 'failed').length);
  const done = Number(r.affected_count ?? (r.actions ?? []).filter((x) => x.status !== 'failed').length);
  const firstErr = (r.actions ?? []).find((x) => x.status === 'failed')?.error;
  if (failed && !done) return { ok: false, text: `Amazon did not accept it${firstErr ? `: ${firstErr}` : '.'}` };
  if (failed) return { ok: true, text: `${done} done, ${failed} not accepted by Amazon${firstErr ? ` (${firstErr})` : ''}.` };
  return { ok: true, text: `Done. ${done} change(s) applied on Amazon.` };
}

