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
import { autopilotService, flattenBuckets } from './autopilot.service.js';
import { changeEventRepository } from '../repositories/change-event.repository.js';
import { listPresetsForClient, getPresetByKey } from '../config/rule-presets.js';
import { noEmDash } from '../utils/plain-text.util.js';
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
    description: 'Propose new bids for keywords or targets (by keyword_id from list_keywords). For "raise/lower by X%" give change_percent (e.g. -20) and let the tool do the maths; give new_bid only for an exact amount. Creates a confirmation card; nothing changes until the admin confirms.',
    parameters: {
      type: 'object',
      properties: {
        updates: {
          type: 'array', minItems: 1, maxItems: 100,
          items: {
            type: 'object',
            properties: {
              keyword_id: { type: 'string' },
              change_percent: { type: 'number', description: 'Relative change, e.g. -20 for 20% lower, 10 for 10% higher. Applied to the current bid.' },
              new_bid: { type: 'number', description: 'An exact amount instead of change_percent.' },
            },
            required: ['keyword_id'], additionalProperties: false,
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
  // ── more lookups ───────────────────────────────────────────────────────────
  {
    kind: 'read', name: 'list_portfolios',
    description: 'Portfolios in this marketplace with ids, state and budget.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    kind: 'read', name: 'list_product_ads',
    description: 'Product ads (one per product per ad group) with product_ad_id and on/off state. Filter by campaign or ASIN.',
    parameters: {
      type: 'object',
      properties: { campaign_id: { type: 'string' }, asin: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'list_negatives',
    description: 'Negative keywords and negative product targets already blocking, with ids (like k-12 or t-5) needed to remove them.',
    parameters: {
      type: 'object',
      properties: { campaign_id: { type: 'string' }, search: { type: 'string' }, limit: { type: 'integer', minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
  },
  {
    kind: 'read', name: 'get_placements',
    description: 'A Sponsored Products campaign\'s bidding strategy and placement boosts (top of search, rest of search, product pages), live from Amazon.',
    parameters: { type: 'object', properties: { campaign_id: { type: 'string' } }, required: ['campaign_id'], additionalProperties: false },
  },
  {
    kind: 'read', name: 'list_automations',
    description: 'Everything that changes this account automatically: AI strategies (with preset, target ACoS, campaigns), custom rules from the Rule Book, day-parting schedules, and Autopilot (mode, paused, latest plans). Returns the ids needed to switch them on or off, change or delete them.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    kind: 'read', name: 'list_strategy_presets',
    description: 'The AI strategy presets that can be applied to campaigns (key, name, what it does, ad type, whether it needs a break-even ACoS).',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  // ── more changes ───────────────────────────────────────────────────────────
  {
    kind: 'write', name: 'change_campaign_settings',
    description: 'Propose other campaign settings: rename, bidding strategy, end date, or move into a portfolio. (Budget and on/off use change_campaign.) Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        new_name: { type: 'string' },
        bid_strategy: { type: 'string', enum: ['LEGACY_FOR_SALES', 'AUTO_FOR_SALES', 'MANUAL'], description: 'Dynamic bids down only, up and down, or fixed.' },
        end_date: { type: 'string', description: 'YYYY-MM-DD.' },
        portfolio_id: { type: 'string' },
        reason: { type: 'string' },
      },
      required: ['campaign_id'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_placement',
    description: 'Propose a placement boost (0 to 900 percent) for a Sponsored Products campaign. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        placement: { type: 'string', enum: ['PLACEMENT_TOP', 'PLACEMENT_REST_OF_SEARCH', 'PLACEMENT_PRODUCT_PAGE'] },
        percentage: { type: 'integer', minimum: 0, maximum: 900 },
      },
      required: ['campaign_id', 'placement', 'percentage'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_ad_group',
    description: 'Propose an ad group change: default bid, pause/turn on, or rename. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        ad_group_id: { type: 'string' },
        default_bid: { type: 'number' },
        state: { type: 'string', enum: ['PAUSED', 'ENABLED'] },
        new_name: { type: 'string' },
      },
      required: ['campaign_id', 'ad_group_id'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'pause_or_enable_product_ads',
    description: 'Propose pausing or turning on product ads (by product_ad_id from list_product_ads). Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        product_ad_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 },
        state: { type: 'string', enum: ['PAUSED', 'ENABLED'] },
      },
      required: ['product_ad_ids', 'state'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'add_product_targets',
    description: 'Propose targeting competitor or own product pages (ASINs) in an existing Sponsored Products manual ad group. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        campaign_id: { type: 'string' },
        ad_group_id: { type: 'string' },
        asins: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 100 },
        bid: { type: 'number' },
      },
      required: ['campaign_id', 'ad_group_id', 'asins', 'bid'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'remove_negatives',
    description: 'Propose removing negative keywords or targets (ids from list_negatives) so those searches can show ads again. Permanent on Amazon. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: { ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 50 } },
      required: ['ids'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'create_portfolio',
    description: 'Propose a new portfolio, optionally with a monthly budget. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: { name: { type: 'string' }, monthly_budget: { type: 'number' } },
      required: ['name'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_portfolio',
    description: 'Propose renaming a portfolio or changing its monthly budget. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: { portfolio_id: { type: 'string' }, new_name: { type: 'string' }, monthly_budget: { type: 'number' } },
      required: ['portfolio_id'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'apply_ai_strategy',
    description: 'Propose putting an AI strategy preset (key from list_strategy_presets) on chosen campaigns of the same ad type ("apply Scale Winners to campaign X"). Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        preset_key: { type: 'string' },
        campaign_ids: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 200 },
        target_acos: { type: 'number', description: 'Percent, e.g. 30.' },
        break_even_acos: { type: 'number', description: 'Percent. Only for presets that need it.' },
        bid_floor: { type: 'number' },
        bid_ceiling: { type: 'number' },
        start_now: { type: 'boolean', description: 'True to switch it on and run now; false to create it switched off. Default true.' },
      },
      required: ['preset_key', 'campaign_ids', 'target_acos'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'change_ai_strategy',
    description: 'Propose switching an EXISTING AI strategy (id from list_automations) to another preset (only one from its can_switch_to list), or new targets. It changes ALL campaigns of that strategy. NOT for putting a strategy on a campaign: that is apply_ai_strategy. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        strategy_id: { type: 'integer' },
        campaign_id: { type: 'string', description: 'If the admin named a campaign, pass it here. It must already belong to this strategy.' },
        preset_key: { type: 'string' },
        target_acos: { type: 'number' },
        break_even_acos: { type: 'number' },
        bid_floor: { type: 'number' },
        bid_ceiling: { type: 'number' },
      },
      required: ['strategy_id', 'preset_key'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'switch_automation',
    description: 'Propose switching an AI strategy, custom rule or day-parting schedule on or off, or deleting it (ids and kinds from list_automations). Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['strategy', 'rule', 'dayparting'] },
        id: { type: 'integer' },
        action: { type: 'string', enum: ['on', 'off', 'delete'] },
      },
      required: ['kind', 'id', 'action'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'run_rule_now',
    description: 'Propose running an AI strategy or custom rule right now. mode test = shows what it would change, changes nothing; live = applies changes. Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: { id: { type: 'integer' }, mode: { type: 'string', enum: ['test', 'live'] } },
      required: ['id', 'mode'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'autopilot',
    description: 'Propose pausing or resuming Autopilot, or approving its plan waiting for approval (plan id from list_automations). Creates a confirmation card.',
    parameters: {
      type: 'object',
      properties: { action: { type: 'string', enum: ['pause', 'resume', 'approve_plan'] }, plan_id: { type: 'integer' } },
      required: ['action'], additionalProperties: false,
    },
  },
  {
    kind: 'write', name: 'undo_change',
    description: 'Propose undoing one change from History (change_id from recent_changes, only where can_undo is true). Goes one step back. Creates a confirmation card.',
    parameters: { type: 'object', properties: { change_id: { type: 'integer' } }, required: ['change_id'], additionalProperties: false },
  },
  {
    kind: 'write', name: 'refresh_data',
    description: 'Propose fetching fresh data from Amazon now: campaigns, orders, or keyword bids. Changes nothing on Amazon. Creates a confirmation card.',
    parameters: { type: 'object', properties: { what: { type: 'string', enum: ['campaigns', 'orders', 'bids'] } }, required: ['what'], additionalProperties: false },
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
    // A target with no bid of its own (auto targets, often) bids the ad group's default.
    `SELECT t.keyword_id, t.keyword, t.targeting, t.match_type, t.targeting_type, t.ad_keyword_status,
            t.campaign_id, t.campaign_name, t.ad_group_id, t.ad_group_name, t.campaign_type,
            COALESCE(NULLIF(t.keyword_bid, 0), NULLIF(ag.default_bid, 0)) AS keyword_bid,
            CASE WHEN COALESCE(t.keyword_bid, 0) = 0 AND COALESCE(ag.default_bid, 0) > 0 THEN 1 ELSE 0 END AS bid_from_ad_group
       FROM all_targeting_list t
       LEFT JOIN (SELECT ad_group_id, MAX(default_bid) AS default_bid FROM advertising_campaign_ad_groups
                   WHERE marketplace_id = ? GROUP BY ad_group_id) ag ON ag.ad_group_id = t.ad_group_id
      WHERE t.marketplace_id = ? AND t.keyword_id IN (${marks(ids.length)})
      ORDER BY t.updated_at ASC`,
    [ctx.marketplaceId, ctx.marketplaceId, ...ids],
  );
  for (const r of rows as RowDataPacket[]) out.set(String(r['keyword_id']), r);
  return out;
}

/**
 * The bid B Mate is shown for a keyword or target. The saved copy is not always right: a
 * target with no bid of its own falls back to the ad group default, and that default can be
 * stale (a £0.02 default on a target paying £0.13 a click under a down-only strategy cannot
 * be true). A bid that cannot explain the CPC is shown as unknown, with the CPC to go by,
 * rather than letting the model compute "lower 20%" from a wrong number. Pure, for the tests.
 */
/**
 * The new bid for one update: an exact amount, or a percent of the current bid (computed
 * here, because the model got "lower 20%" wrong in testing). Pure, for the tests.
 */
export function targetBid(old: number | null, u: { new_bid?: number; change_percent?: number }, label: string): number {
  if (u.change_percent != null && Number.isFinite(Number(u.change_percent))) {
    if (old == null) throw new ToolRefused(`The current bid of "${label}" is not known, so a percent cannot be applied. Propose an exact new_bid (for example based on its avg_cpc).`);
    const pct = Number(u.change_percent);
    if (pct <= -100) throw new ToolRefused('A bid cannot go down by 100% or more. Pause the keyword instead.');
    return r2(old * (1 + pct / 100));
  }
  if (u.new_bid == null || !Number.isFinite(Number(u.new_bid))) throw new ToolRefused(`Give "${label}" a change_percent or a new_bid.`);
  return r2(Number(u.new_bid));
}

export function bidView(m: RowDataPacket | Record<string, unknown> | undefined, avgCpc: number | null, currency: string): { current_bid: number | null; avg_cpc: number | null; bid_note?: string } {
  const bid = m?.['keyword_bid'] == null || Number(m['keyword_bid']) === 0 ? null : Number(m['keyword_bid']);
  const fromAdGroup = Number(m?.['bid_from_ad_group']) === 1;
  // Dynamic bidding can at most double a bid, so a CPC above twice the bid means the copy is old.
  const stale = bid != null && avgCpc != null && avgCpc > bid * 2;
  if (bid == null || stale) {
    return { current_bid: null, avg_cpc: avgCpc, bid_note: `current bid unknown (our saved copy is out of date)${avgCpc != null ? `; it pays about ${currency}${avgCpc.toFixed(2)} a click` : ''}` };
  }
  return { current_bid: bid, avg_cpc: avgCpc, ...(fromAdGroup ? { bid_note: 'no bid of its own, uses the ad group default bid' } : {}) };
}

const labelOf = (m: RowDataPacket | undefined, id: string): string =>
  String(m?.['keyword'] || m?.['targeting'] || id);

/** The whole previous calendar month, all campaigns together. */
async function lastCalendarMonth(ctx: ToolContext): Promise<Record<string, unknown>> {
  const now = new Date();
  const from = ymd(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)));
  const to = ymd(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 0)));
  const { flat } = await campaignTotals(ctx, from, to);
  let spend = 0, sales = 0, orders = 0;
  for (const v of flat.values()) { spend += v.kpi?.spend ?? 0; sales += v.kpi?.sales ?? 0; orders += v.kpi?.orders ?? 0; }
  return {
    from, to, spend: r2(spend), sales: r2(sales), orders: Math.round(orders),
    acos: acos(spend, sales), roas: spend > 0 ? r2(sales / spend) : null,
  };
}

/**
 * Pick the one campaign a name refers to. Pure, for the tests. An exact name wins; otherwise
 * a unique part-match; several matches are a question for the admin, not a guess.
 */
export function matchCampaign(value: string, campaigns: Array<{ campaign_id: string; campaign_name: string }>): string {
  const v = value.trim().toLowerCase();
  const exact = campaigns.filter((c) => c.campaign_name.toLowerCase() === v);
  if (exact.length === 1) return exact[0]!.campaign_id;
  const part = campaigns.filter((c) => c.campaign_name.toLowerCase().includes(v));
  if (part.length === 1) return part[0]!.campaign_id;
  if (!part.length) throw new ToolRefused(`No campaign is called "${value}". Use list_campaigns to find it.`);
  throw new ToolRefused(`"${value}" matches ${part.length} campaigns: ${part.slice(0, 6).map((c) => `${c.campaign_name} (${c.campaign_id})`).join('; ')}. Ask the admin which one.`);
}

/**
 * The model often passes a campaign NAME where a tool wants the id, which made lookups come
 * back empty ("no search terms in this campaign"). Names are turned into ids here, before
 * any tool runs.
 */
export async function normalizeCampaignArgs(ctx: ToolContext, args: Record<string, unknown>): Promise<Record<string, unknown>> {
  const isId = (v: unknown): boolean => /^\d+$/.test(String(v ?? '').trim());
  const needs = (args['campaign_id'] != null && !isId(args['campaign_id']))
    || (Array.isArray(args['campaign_ids']) && (args['campaign_ids'] as unknown[]).some((v) => !isId(v)));
  if (!needs) return args;
  const seen = new Set<string>();
  const list = (await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }))
    .filter((m) => String(m['state'] ?? '').toUpperCase() !== 'ARCHIVED')
    .map((m) => ({ campaign_id: String(m['campaign_id']), campaign_name: String(m['campaign_name'] ?? '') }))
    .filter((c) => !seen.has(c.campaign_id) && seen.add(c.campaign_id));
  const out = { ...args };
  if (out['campaign_id'] != null && !isId(out['campaign_id'])) out['campaign_id'] = matchCampaign(String(out['campaign_id']), list);
  if (Array.isArray(out['campaign_ids'])) out['campaign_ids'] = (out['campaign_ids'] as unknown[]).map((v) => (isId(v) ? String(v).trim() : matchCampaign(String(v), list)));
  return out;
}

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
      ads_last_calendar_month: await lastCalendarMonth(ctx).catch(() => null),
      periods_note: 'ads.this_month runs from the 1st to data_through. ads.last_30 is the 30 days ending data_through (it overlaps this month; it is NOT last month). ads_last_calendar_month is the whole previous calendar month.',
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
        ...bidView(m, Number(r['clicks'] ?? 0) > 0 ? r2(Number(r['spend'] ?? 0) / Number(r['clicks'])) : null, currencySymbolFor(ctx.marketplaceId)),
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
              MAX(campaign_id) AS campaign_id, MAX(ad_group_id) AS ad_group_id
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
        return { term: r['term'], spend, sales, orders: Number(r['orders'] ?? 0), clicks: Number(r['clicks'] ?? 0), acos: acos(spend, sales), campaign_id: r['campaign_id'], ad_group_id: r['ad_group_id'] };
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

  async list_portfolios(ctx) {
    const list = await advertisingService.getAllPortfolios(ctx.userId, ctx.marketplaceId);
    return {
      currency: currencySymbolFor(ctx.marketplaceId),
      portfolios: (list as unknown as Array<Record<string, unknown>>).slice(0, 100).map((p) => {
        const b = (p['budget'] ?? {}) as Record<string, unknown>;
        return { portfolio_id: String(p['portfolioId'] ?? ''), name: p['name'] ?? null, state: p['state'] ?? null, budget: b['amount'] ?? null, budget_policy: b['policy'] ?? null };
      }),
    };
  },

  async list_product_ads(ctx, a) {
    const where = ['pa.marketplace_id = ?'];
    const params: unknown[] = [ctx.marketplaceId];
    if (a['campaign_id']) { where.push('pa.campaign_id = ?'); params.push(String(a['campaign_id'])); }
    if (a['asin']) { where.push('UPPER(pa.asin) = ?'); params.push(String(a['asin']).trim().toUpperCase()); }
    const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
      `SELECT pa.product_ad_id, UPPER(pa.asin) AS asin, pa.sku, pa.product_ads_state AS state, pa.campaign_id, pa.ad_group_id,
              pa.advertising_type, MAX(c.campaign_name) AS campaign
         FROM advertising_product_ads pa
         LEFT JOIN all_campaign_list c ON c.campaign_id = pa.campaign_id AND c.marketplace_id = pa.marketplace_id
        WHERE ${where.join(' AND ')} AND pa.product_ad_id IS NOT NULL AND UPPER(COALESCE(pa.product_ads_state, '')) <> 'ARCHIVED'
        GROUP BY pa.product_ad_id, pa.asin, pa.sku, pa.product_ads_state, pa.campaign_id, pa.ad_group_id, pa.advertising_type
        LIMIT ?`,
      [...params, clampInt(a['limit'], 1, 50, 30)],
    );
    return { product_ads: rows };
  },

  async list_negatives(ctx, a) {
    const out = await advertisingService.listNegativeTargeting(ctx.userId, {
      marketplace_id: ctx.marketplaceId,
      ...(a['campaign_id'] ? { campaign_id: String(a['campaign_id']) } : {}),
      ...(a['search'] ? { search: String(a['search']) } : {}),
      page: 1, pageSize: clampInt(a['limit'], 1, 50, 30),
    });
    return {
      totals: out.totals,
      negatives: (out.records as Array<Record<string, unknown>>).map((r) => ({
        id: r['id'], kind: r['entity'], level: r['level'], value: r['value'], match_type: r['match_type'], campaign_id: r['campaign_id'], ad_group_id: r['ad_group_id'],
      })),
    };
  },

  async get_placements(ctx, a) {
    const data = await advertisingService.getCampaignPlacements(ctx.userId, { marketplace_id: ctx.marketplaceId, campaign_id: String(a['campaign_id'] ?? '') });
    return { campaign_id: a['campaign_id'], bidding: data };
  },

  async list_automations(ctx) {
    const [strategies, rules, schedules, settings, plans, owned] = await Promise.all([
      rulePresetService.listActiveStrategies(ctx.userId, ctx.marketplaceId).catch(() => ({ records: [] as Array<Record<string, unknown>> })),
      advertisingService.listRules(ctx.userId, { marketplace_id: ctx.marketplaceId, rule_mode_not: 'AI_STRATEGY', page: 1, pageSize: 100 } as never)
        .catch(() => ({ records: [] as Array<Record<string, unknown>> })),
      advertisingService.listDayparting(ctx.userId, { marketplace_id: ctx.marketplaceId } as never).catch(() => [] as unknown),
      autopilotRepository.getSettings(ctx.dbName, ctx.marketplaceId).catch(() => null),
      autopilotService.listPlans(ctx.userId, { marketplace_id: ctx.marketplaceId }, 5, 0).catch(() => ({ rows: [] as Array<Record<string, unknown>> })),
      autopilotRepository.listOwnMasterIds(ctx.dbName, ctx.marketplaceId).catch(() => new Set<number>()),
    ]);
    const sched = (Array.isArray(schedules) ? schedules : ((schedules as { records?: unknown[] })?.records ?? [])) as Array<Record<string, unknown>>;
    return {
      ai_strategies: (strategies.records as Array<Record<string, unknown>>).map((s) => ({
        id: Number(s['id']), name: s['name'], on: s['rule_status'] === 'ACTIVE', preset_key: s['preset_key'], preset: s['preset_name'],
        ad_type: s['ad_type'], target_acos: s['target_acos'], campaigns: Object.values((s['campaign_list'] ?? {}) as Record<string, string>).slice(0, 20),
        campaign_count: Object.keys((s['campaign_list'] ?? {}) as object).length, run_by_autopilot: owned.has(Number(s['id'])), last_run_at: s['last_run_at'] ?? null,
        // A strategy can only switch within its ad type; listing the choices saves refused tries.
        can_switch_to: listPresetsForClient()
          .filter((p) => p.ad_type === (s['ad_type'] ?? 'SPONSORED_PRODUCTS') && p.key !== s['preset_key'])
          .map((p) => ({ preset_key: p.key, name: noEmDash(p.name), needs_break_even: p.needs_break_even })),
      })),
      custom_rules: (rules.records as Array<Record<string, unknown>>).map((r) => ({
        id: Number(r['id']), name: noEmDash(r['name'] == null ? null : String(r['name'])), on: r['rule_status'] === 'ACTIVE', type: r['rule_type'] ?? null,
        campaign_count: Object.keys((r['campaign_list'] ?? {}) as object).length,
      })),
      dayparting_schedules: sched.map((d) => ({
        id: Number(d['id']), name: d['name'], on: ['1', 'ACTIVE', 'true'].includes(String(d['status']).toUpperCase()), source: d['source'] ?? 'manual',
      })),
      autopilot: settings
        ? { mode: settings.mode, paused: settings.paused_at != null, target_acos: settings.target_acos, monthly_budget_cap: settings.monthly_budget_cap }
        : { mode: 'off' },
      autopilot_latest_plans: ((plans as { rows: Array<Record<string, unknown>> }).rows ?? []).map((p) => ({ plan_id: Number(p['id']), status: p['status'], created_at: p['created_at'] ?? null })),
    };
  },

  async list_strategy_presets() {
    return {
      presets: listPresetsForClient().map((p) => ({
        key: p.key, name: noEmDash(p.name), what_it_does: noEmDash(p.tagline ?? null), ad_type: p.ad_type, needs_break_even: p.needs_break_even, recommended: p.recommended,
      })),
    };
  },
};

// ─── write tools: prepare (check + summary) and execute ──────────────────────

export interface Prepared {
  summary: string;
  args: Record<string, unknown>;
  /**
   * A small change that is easy to take back (History undo, or switching it on again). It runs
   * straight away instead of waiting for Confirm. Anything bigger, new or permanent leaves this
   * unset and waits for the admin.
   */
  auto?: boolean;
}

/** Most items a small change may touch and still run without Confirm. */
export const AUTO_MAX_ITEMS = 20;
/** Largest move (as a share of the current value) that still counts as small. */
export const AUTO_MAX_SHARE = 0.2;

/** True when new is within AUTO_MAX_SHARE of a KNOWN old value. Pure, for the tests. */
export function smallMove(oldV: number | null | undefined, newV: number): boolean {
  if (oldV == null || !(Number(oldV) > 0)) return false;
  return Math.abs(newV - Number(oldV)) / Number(oldV) <= AUTO_MAX_SHARE + 1e-9;
}

function minBid(ctx: ToolContext): number { return getBidLimits(ctx.marketplaceId).minBid ?? 0.02; }
function money(ctx: ToolContext, n: number): string { return `${currencySymbolFor(ctx.marketplaceId)}${Number(n).toFixed(2)}`; }

export const bmateWriteTools: Record<string, {
  prepare: (ctx: ToolContext, a: Record<string, unknown>) => Promise<Prepared>;
  execute: (ctx: ToolContext, a: Record<string, unknown>) => Promise<unknown>;
}> = {
  change_keyword_bids: {
    async prepare(ctx, a) {
      const ups = (a['updates'] as Array<{ keyword_id: string; new_bid?: number; change_percent?: number }>) ?? [];
      const meta = await targetMeta(ctx, ups.map((u) => String(u.keyword_id)));
      const lines: string[] = [];
      const clean: Array<Record<string, unknown>> = [];
      let small = ups.length <= AUTO_MAX_ITEMS;
      for (const u of ups) {
        const m = meta.get(String(u.keyword_id));
        if (!m) throw new ToolRefused(`Keyword ${u.keyword_id} was not found in this account. Use list_keywords to get real ids.`);
        const old = Number(m['bid_from_ad_group']) === 1 || m['keyword_bid'] == null ? null : Number(m['keyword_bid']);
        const bid = targetBid(old, u, labelOf(m, u.keyword_id));
        if (!(bid >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
        if (old != null && r2(old) === bid) throw new ToolRefused(`"${labelOf(m, u.keyword_id)}" already bids ${money(ctx, bid)}. Nothing would change; pick a different amount.`);
        if (old != null && bid > old * 5 && bid - old > 1) throw new ToolRefused(`${money(ctx, bid)} is more than 5 times the current ${money(ctx, old)} bid for "${labelOf(m, u.keyword_id)}". Ask the admin to confirm such a big jump in chat first, then use a smaller step.`);
        clean.push({ keyword_id: String(u.keyword_id), bid, campaign_type: m['campaign_type'] ?? 'SPONSORED_PRODUCTS', targeting_type: /TARGETING_EXPRESSION/i.test(`${m['match_type'] ?? ''} ${m['targeting_type'] ?? ''}`) ? 'TARGETING_EXPRESSION' : undefined });
        if (!smallMove(old, bid)) small = false;
        const dir = old == null ? '' : bid > old ? ` (up ${Math.round(((bid - old) / old) * 100)}%)` : ` (down ${Math.round(((old - bid) / old) * 100)}%)`;
        lines.push(`"${labelOf(m, u.keyword_id)}" (${m['campaign_name'] ?? 'campaign'}): ${old == null ? '?' : money(ctx, old)} -> ${money(ctx, bid)}${dir}`);
      }
      return { summary: `Change ${clean.length} bid(s):\n${lines.join('\n')}`, args: { updates: clean }, auto: small };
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
      return { summary: `${state === 'PAUSED' ? 'Pause' : 'Turn on'} ${clean.length} keyword(s):\n${lines.join('\n')}`, args: { updates: clean }, auto: clean.length <= AUTO_MAX_ITEMS };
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
      let small = true;
      if (a['daily_budget'] != null) {
        const b = r2(Number(a['daily_budget']));
        if (!(b >= 1)) throw new ToolRefused('A daily budget must be at least 1.');
        item['budget'] = b;
        if (!smallMove(meta['budget_amount'] == null ? null : Number(meta['budget_amount']), b)) small = false;
        parts.push(`daily budget ${meta['budget_amount'] == null ? '?' : money(ctx, Number(meta['budget_amount']))} -> ${money(ctx, b)}`);
      }
      // A state it already has is not a change (the model tends to add ENABLED to a budget raise).
      if (a['state'] && String(meta['state'] ?? '').toUpperCase() !== a['state']) {
        item['state'] = a['state']; parts.push(a['state'] === 'PAUSED' ? 'pause it' : 'turn it on');
      }
      if (!parts.length) throw new ToolRefused(a['state'] ? `The campaign is already ${String(a['state']).toLowerCase()}.` : 'Say what to change: daily_budget and/or state.');
      return { summary: `Campaign "${meta['campaign_name']}": ${parts.join(', ')}`, args: { campaigns: [item] }, auto: small };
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
      const asins = terms.filter((t) => /^b0[a-z0-9]{8}$/i.test(t));
      const words = terms.filter((t) => !/^b0[a-z0-9]{8}$/i.test(t));
      return {
        summary: [
          `Block in ad group ${agid}:`,
          ...(words.length ? [`${words.length} search term(s) as negative ${mt === 'NEGATIVE_EXACT' ? 'exact' : 'phrase'}: ${words.join(', ')}`] : []),
          ...(asins.length ? [`${asins.length} product page(s) as negative product targets: ${asins.map((x) => x.toUpperCase()).join(', ')}`] : []),
        ].join('\n'),
        args: { negative_keywords: terms.map((t) => ({ campaign_id: cid, ad_group_id: agid, keyword_text: t, match_type: mt })) },
      };
    },
    async execute(ctx, a) {
      return advertisingService.createNegativeKeywords(ctx.userId, { marketplace_id: ctx.marketplaceId, negative_keywords: a['negative_keywords'] as never });
    },
  },

  change_campaign_settings: {
    async prepare(ctx, a) {
      const meta = await campaignMeta(ctx, String(a['campaign_id'] ?? ''));
      const body: Record<string, unknown> = { campaign_id: String(meta['campaign_id']) };
      const parts: string[] = [];
      if (a['new_name']) { body['campaign_name'] = String(a['new_name']).trim(); parts.push(`rename to "${body['campaign_name']}"`); }
      if (a['bid_strategy']) {
        if (adTypeOfCampaign(meta) !== 'SP') throw new ToolRefused('Bidding strategy can only be changed on Sponsored Products campaigns.');
        body['bid_strategy'] = a['bid_strategy'];
        parts.push(`bidding: ${BID_STRATEGY_WORDS[String(a['bid_strategy'])] ?? a['bid_strategy']}`);
      }
      if (a['end_date']) {
        const d = String(a['end_date']);
        if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || d < ymd(new Date())) throw new ToolRefused('The end date must be today or later, as YYYY-MM-DD.');
        body['end_date'] = d; parts.push(`end on ${d}`);
      }
      if (a['portfolio_id']) {
        const pf = (await advertisingService.getAllPortfolios(ctx.userId, ctx.marketplaceId) as unknown as Array<Record<string, unknown>>)
          .find((p) => String(p['portfolioId']) === String(a['portfolio_id']));
        if (!pf) throw new ToolRefused('That portfolio was not found. Use list_portfolios.');
        body['portfolio_id'] = String(a['portfolio_id']); parts.push(`move into portfolio "${pf['name']}"`);
      }
      if (!parts.length) throw new ToolRefused('Say what to change: new_name, bid_strategy, end_date or portfolio_id.');
      return { summary: `Campaign "${meta['campaign_name']}": ${parts.join(', ')}`, args: body };
    },
    async execute(ctx, a) {
      return advertisingService.updateCampaign(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never);
    },
  },

  change_placement: {
    async prepare(ctx, a) {
      const meta = await campaignMeta(ctx, String(a['campaign_id'] ?? ''));
      if (adTypeOfCampaign(meta) !== 'SP') throw new ToolRefused('Placement boosts can only be changed on Sponsored Products campaigns.');
      const pct = clampInt(a['percentage'], 0, 900, -1);
      if (pct < 0) throw new ToolRefused('The boost must be between 0 and 900 percent.');
      const placement = String(a['placement']);
      return {
        summary: `Campaign "${meta['campaign_name']}": ${PLACEMENT_WORDS[placement] ?? placement} boost to ${pct}%`,
        args: { campaign_id: String(meta['campaign_id']), placement, percentage: pct },
      };
    },
    async execute(ctx, a) {
      return advertisingService.updateCampaignPlacement(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never);
    },
  },

  change_ad_group: {
    async prepare(ctx, a) {
      const meta = await campaignMeta(ctx, String(a['campaign_id'] ?? ''));
      const agid = String(a['ad_group_id'] ?? '');
      const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
        `SELECT MAX(ad_group_name) AS name FROM all_targeting_list WHERE marketplace_id = ? AND campaign_id = ? AND ad_group_id = ?`,
        [ctx.marketplaceId, String(meta['campaign_id']), agid],
      );
      const name = (rows as RowDataPacket[])[0]?.['name'];
      if (name == null) throw new ToolRefused('That ad group was not found in this campaign. Use list_ad_groups.');
      const body: Record<string, unknown> = { campaign_id: String(meta['campaign_id']), ad_group_id: agid };
      const parts: string[] = [];
      if (a['default_bid'] != null) {
        const bid = r2(Number(a['default_bid']));
        if (!(bid >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
        body['default_bid'] = bid; parts.push(`default bid ${money(ctx, bid)}`);
      }
      if (a['state']) { body['state'] = a['state']; parts.push(a['state'] === 'PAUSED' ? 'pause it' : 'turn it on'); }
      if (a['new_name']) { body['ad_group_name'] = String(a['new_name']).trim(); parts.push(`rename to "${body['ad_group_name']}"`); }
      if (!parts.length) throw new ToolRefused('Say what to change: default_bid, state or new_name.');
      return { summary: `Ad group "${name}" in "${meta['campaign_name']}": ${parts.join(', ')}`, args: body, auto: body['default_bid'] == null && body['ad_group_name'] == null };
    },
    async execute(ctx, a) {
      return advertisingService.updateAdGroup(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never);
    },
  },

  pause_or_enable_product_ads: {
    async prepare(ctx, a) {
      const ids = [...new Set(((a['product_ad_ids'] as string[]) ?? []).map(String))];
      const state = a['state'] === 'ENABLED' ? 'ENABLED' : 'PAUSED';
      const [rows] = await getTenantPool(ctx.dbName).query<RowDataPacket[]>(
        `SELECT product_ad_id, MAX(asin) AS asin, MAX(sku) AS sku FROM advertising_product_ads
          WHERE marketplace_id = ? AND product_ad_id IN (${marks(ids.length)}) GROUP BY product_ad_id`,
        [ctx.marketplaceId, ...ids],
      );
      const found = new Map((rows as RowDataPacket[]).map((r) => [String(r['product_ad_id']), r]));
      const missing = ids.filter((i) => !found.has(i));
      if (missing.length) throw new ToolRefused(`Product ad ${missing[0]} was not found in this account. Use list_product_ads.`);
      return {
        summary: `${state === 'PAUSED' ? 'Pause' : 'Turn on'} ${ids.length} product ad(s):\n${ids.map((i) => `${found.get(i)!['asin']} (SKU ${found.get(i)!['sku'] ?? '?'})`).join('\n')}`,
        args: { ids, state },
        auto: ids.length <= AUTO_MAX_ITEMS,
      };
    },
    async execute(ctx, a) {
      const actions: Array<{ status: string; error: string | null }> = [];
      for (const id of a['ids'] as string[]) {
        try {
          await advertisingService.updateProductAdState(ctx.userId, id, { marketplace_id: ctx.marketplaceId, state: a['state'] } as never);
          actions.push({ status: 'success', error: null });
        } catch (err) { actions.push({ status: 'failed', error: (err as Error).message }); }
      }
      return { actions };
    },
  },

  add_product_targets: {
    async prepare(ctx, a) {
      const meta = await campaignMeta(ctx, String(a['campaign_id'] ?? ''));
      if (adTypeOfCampaign(meta) !== 'SP') throw new ToolRefused('Product targets can be added here only to Sponsored Products campaigns.');
      const asins = [...new Set(((a['asins'] as string[]) ?? []).map((x) => String(x).trim().toUpperCase()))];
      const bad = asins.filter((x) => !/^B0[A-Z0-9]{8}$|^[0-9]{9}[0-9X]$/.test(x));
      if (bad.length) throw new ToolRefused(`${bad[0]} does not look like an ASIN.`);
      const bid = r2(Number(a['bid']));
      if (!(bid >= minBid(ctx))) throw new ToolRefused(`A bid cannot be below ${money(ctx, minBid(ctx))}.`);
      const agid = String(a['ad_group_id']);
      return {
        summary: `Target ${asins.length} product page(s) in "${meta['campaign_name']}" (ad group ${agid}) at ${money(ctx, bid)}:\n${asins.join(', ')}`,
        args: { targets: asins.map((x) => ({ campaign_id: String(meta['campaign_id']), ad_group_id: agid, expression_type: 'asinSameAs', value: x, bid, state: 'ENABLED' })) },
      };
    },
    async execute(ctx, a) {
      return advertisingService.createProductTargets(ctx.userId, { marketplace_id: ctx.marketplaceId, targets: a['targets'] as never });
    },
  },

  remove_negatives: {
    async prepare(ctx, a) {
      const ids = [...new Set(((a['ids'] as string[]) ?? []).map(String))];
      const found = await advertisingRepository.getNegativesByIds(ctx.dbName, ctx.marketplaceId, ids);
      const byId = new Map(found.map((f) => [String(f.id), f]));
      const missing = ids.filter((i) => !byId.has(i));
      if (missing.length) throw new ToolRefused(`Negative ${missing[0]} was not found. Use list_negatives to get real ids.`);
      return {
        summary: `Remove ${ids.length} negative(s), so these can show ads again (cannot be undone on Amazon):\n${ids.map((i) => `"${byId.get(i)!.value ?? byId.get(i)!.amazon_id}"`).join(', ')}`,
        args: { ids },
      };
    },
    async execute(ctx, a) {
      return advertisingService.deleteNegativeTargeting(ctx.userId, { marketplace_id: ctx.marketplaceId, ids: a['ids'] as string[] });
    },
  },

  create_portfolio: {
    async prepare(ctx, a) {
      const name = String(a['name'] ?? '').trim();
      if (!name) throw new ToolRefused('The portfolio needs a name.');
      const body: Record<string, unknown> = { name, state: 'ENABLED' };
      let line = `Create portfolio "${name}"`;
      if (a['monthly_budget'] != null) {
        const amt = r2(Number(a['monthly_budget']));
        if (!(amt >= 1)) throw new ToolRefused('A monthly budget must be at least 1.');
        Object.assign(body, { amount: amt, policy: 'MONTHLY_RECURRING', currency_code: getMarketplaceById(ctx.marketplaceId)?.currency_code ?? undefined });
        line += ` with a monthly budget of ${money(ctx, amt)}`;
      }
      return { summary: line, args: body };
    },
    async execute(ctx, a) {
      return portfolioOutcome(await advertisingService.createPortfolio(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never));
    },
  },

  change_portfolio: {
    async prepare(ctx, a) {
      const pf = (await advertisingService.getAllPortfolios(ctx.userId, ctx.marketplaceId) as unknown as Array<Record<string, unknown>>)
        .find((p) => String(p['portfolioId']) === String(a['portfolio_id']));
      if (!pf) throw new ToolRefused('That portfolio was not found. Use list_portfolios.');
      const body: Record<string, unknown> = { portfolio_id: String(a['portfolio_id']), name: String(a['new_name'] ?? pf['name'] ?? '').trim() };
      const parts: string[] = [];
      if (a['new_name']) parts.push(`rename to "${body['name']}"`);
      if (a['monthly_budget'] != null) {
        const amt = r2(Number(a['monthly_budget']));
        if (!(amt >= 1)) throw new ToolRefused('A monthly budget must be at least 1.');
        Object.assign(body, { amount: amt, policy: 'MONTHLY_RECURRING', currency_code: getMarketplaceById(ctx.marketplaceId)?.currency_code ?? undefined });
        parts.push(`monthly budget ${money(ctx, amt)}`);
      }
      if (!parts.length) throw new ToolRefused('Say what to change: new_name or monthly_budget.');
      return { summary: `Portfolio "${pf['name']}": ${parts.join(', ')}`, args: body };
    },
    async execute(ctx, a) {
      return portfolioOutcome(await advertisingService.updatePortfolio(ctx.userId, { marketplace_id: ctx.marketplaceId, ...(a as object) } as never));
    },
  },

  apply_ai_strategy: {
    async prepare(ctx, a) {
      const preset = getPresetByKey(String(a['preset_key'] ?? ''));
      if (!preset) throw new ToolRefused('That preset does not exist. Use list_strategy_presets.');
      const presetType = TYPE_OF_AD[preset.adType ?? 'SPONSORED_PRODUCTS'] ?? 'SP';
      const all = await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId });
      const ids = [...new Set(((a['campaign_ids'] as string[]) ?? []).map(String))];
      const campaigns: Array<{ campaign_id: string; campaign_name: string }> = [];
      const existing = (await rulePresetService.listActiveStrategies(ctx.userId, ctx.marketplaceId).catch(() => ({ records: [] }))).records as Array<Record<string, unknown>>;
      const autopilotOwned = await autopilotRepository.listOwnMasterIds(ctx.dbName, ctx.marketplaceId).catch(() => new Set<number>());
      for (const id of ids) {
        const m = all.find((x) => String(x['campaign_id']) === id);
        if (!m) throw new ToolRefused(`Campaign ${id} was not found. Use list_campaigns.`);
        const owner = existing.find((s) => s['rule_status'] === 'ACTIVE' && Object.keys((s['campaign_list'] ?? {}) as object).includes(id));
        if (owner && autopilotOwned.has(Number(owner['id']))) {
          throw new ToolRefused(`"${m['campaign_name']}" is managed by Autopilot (its strategy "${owner['name']}"). Tell the admin: to put a different strategy on it, take it out of Autopilot's products first, or pause Autopilot.`);
        }
        if (owner) {
          throw new ToolRefused(`"${m['campaign_name']}" is already run by the AI strategy "${owner['name']}" (id ${owner['id']}). Two strategies on one campaign would fight. Ask the admin: switch that strategy instead (change_ai_strategy changes it for ALL its ${Object.keys((owner['campaign_list'] ?? {}) as object).length} campaigns), or leave this campaign out.`);
        }
        if (adTypeOfCampaign(m) !== presetType) throw new ToolRefused(`"${m['campaign_name']}" is not a ${presetType} campaign, and this preset is for ${presetType} only.`);
        campaigns.push({ campaign_id: id, campaign_name: String(m['campaign_name'] ?? id) });
      }
      const p = presetParams(a, Boolean(preset.needsBreakEven));
      const startNow = a['start_now'] !== false;
      return {
        summary: [
          `Apply AI strategy "${noEmDash(preset.name)}" to ${campaigns.length} campaign(s), target ACoS ${p.target_acos}%${p.break_even != null ? `, break-even ${p.break_even}%` : ''}`,
          `${startNow ? 'Switch it on and run it now' : 'Create it switched off'}`,
          `Campaigns: ${campaigns.slice(0, 10).map((c) => c.campaign_name).join(', ')}${campaigns.length > 10 ? ', ...' : ''}`,
        ].join('\n'),
        args: { preset_key: preset.key, campaigns, ...p, activate: startNow, run_now: startNow },
      };
    },
    async execute(ctx, a) {
      return rulePresetService.bulkApplyPreset(ctx.userId, { marketplace_id: ctx.marketplaceId, marketplace_name: getMarketplaceById(ctx.marketplaceId)?.name, ...(a as object) } as never);
    },
  },

  change_ai_strategy: {
    async prepare(ctx, a) {
      const s = await strategyById(ctx, Number(a['strategy_id']));
      const camps = (s['campaign_list'] ?? {}) as Record<string, string>;
      if (a['campaign_id'] != null && !(String(a['campaign_id']) in camps)) {
        throw new ToolRefused(`That campaign is not in the strategy "${s['name']}" (it runs: ${Object.values(camps).slice(0, 5).join(', ')}). To put a preset on that campaign, use apply_ai_strategy instead.`);
      }
      const preset = getPresetByKey(String(a['preset_key'] ?? ''));
      if (!preset) throw new ToolRefused('That preset does not exist. Use list_strategy_presets.');
      if ((preset.adType ?? 'SPONSORED_PRODUCTS') !== (s['ad_type'] ?? 'SPONSORED_PRODUCTS')) throw new ToolRefused('A strategy can only switch to a preset of the same ad type.');
      const p = presetParams({ target_acos: s['target_acos'], break_even_acos: s['break_even'], bid_floor: s['bid_floor'], bid_ceiling: s['bid_ceiling'], ...a }, Boolean(preset.needsBreakEven));
      const samePreset = preset.key === s['preset_key'];
      const same = (x: unknown, y: unknown): boolean => (x == null || Number(x) === 0 ? null : Number(x)) === (y == null || Number(y) === 0 ? null : Number(y));
      if (samePreset && same(p.target_acos, s['target_acos']) && same(p.break_even, s['break_even']) && same(p.bid_floor, s['bid_floor']) && same(p.bid_ceiling, s['bid_ceiling'])) {
        throw new ToolRefused(`Nothing would change: "${s['name']}" already uses ${s['preset_name']} at ${s['target_acos']}% target ACoS. Ask the admin which preset (list_strategy_presets, same ad type) or which target ACoS to switch to.`);
      }
      const acosPart = same(p.target_acos, s['target_acos']) ? `target ACoS stays ${p.target_acos}%` : `target ACoS ${s['target_acos'] ?? '?'}% -> ${p.target_acos}%`;
      return {
        summary: (samePreset
          ? `AI strategy "${s['name']}": keep ${noEmDash(preset.name)}, ${acosPart}. Same campaigns, same on/off.`
          : `Switch AI strategy "${s['name']}" from ${s['preset_name'] ?? 'its preset'} to ${noEmDash(preset.name)}, ${acosPart}. Same campaigns, same on/off.`
        ) + `
Affects ${Object.keys(camps).length} campaign(s): ${Object.values(camps).slice(0, 8).join(', ')}${Object.keys(camps).length > 8 ? ', ...' : ''}`,
        args: { strategy_id: Number(s['id']), preset_key: preset.key, ...p },
      };
    },
    async execute(ctx, a) {
      const { strategy_id, ...rest } = a as Record<string, unknown>;
      return rulePresetService.changeStrategy(ctx.userId, Number(strategy_id), { marketplace_id: ctx.marketplaceId, ...rest } as never);
    },
  },

  switch_automation: {
    async prepare(ctx, a) {
      const kind = String(a['kind']); const id = Number(a['id']); const action = String(a['action']);
      let name: string;
      if (kind === 'strategy') {
        const s = await strategyById(ctx, id);
        name = `AI strategy "${s['name']}"`;
      } else if (kind === 'rule') {
        const { master } = await advertisingRepository.getMasterRuleById(ctx.dbName, id);
        const m = master as Record<string, unknown> | null;
        if (!m || String(m['marketplace_id']) !== ctx.marketplaceId || m['rule_mode'] === 'AI_STRATEGY') throw new ToolRefused('That rule was not found. Use list_automations.');
        name = `rule "${noEmDash(String(m['name'] ?? id))}"`;
      } else {
        const d = await advertisingRepository.getDaypartingById(ctx.dbName, id) as Record<string, unknown> | null;
        if (!d || String(d['marketplace_id']) !== ctx.marketplaceId) throw new ToolRefused('That day-parting schedule was not found. Use list_automations.');
        if (String(d['source'] ?? '') === 'autopilot') throw new ToolRefused('Autopilot runs this schedule. Pause Autopilot instead.');
        name = `day-parting schedule "${d['name']}"`;
      }
      const verb = action === 'on' ? 'Switch on' : action === 'off' ? 'Switch off' : 'Delete';
      return { summary: `${verb} ${name}${action === 'delete' ? ' (cannot be undone)' : ''}`, args: { kind, id, action }, auto: action === 'off' };
    },
    async execute(ctx, a) {
      const id = Number(a['id']); const action = String(a['action']);
      if (a['kind'] === 'strategy') {
        return action === 'delete' ? rulePresetService.deleteStrategy(ctx.userId, id) : rulePresetService.setStrategyStatus(ctx.userId, id, action === 'on' ? 'ACTIVE' : 'INACTIVE');
      }
      if (a['kind'] === 'rule') {
        return action === 'delete' ? advertisingService.deleteRule(ctx.userId, id) : advertisingService.updateRuleStatus(ctx.userId, id, action === 'on' ? 'ACTIVE' : 'INACTIVE');
      }
      return action === 'delete' ? advertisingService.deleteDayparting(ctx.userId, id) : advertisingService.toggleDaypartingStatus(ctx.userId, id, action === 'on' ? '1' : '0');
    },
  },

  run_rule_now: {
    async prepare(ctx, a) {
      const id = Number(a['id']);
      const { master } = await advertisingRepository.getMasterRuleById(ctx.dbName, id);
      const m = master as Record<string, unknown> | null;
      if (!m || String(m['marketplace_id']) !== ctx.marketplaceId) throw new ToolRefused('That strategy or rule was not found. Use list_automations.');
      const live = a['mode'] === 'live';
      return {
        summary: `Run "${noEmDash(String(m['name'] ?? id))}" now, ${live ? 'LIVE: it will change bids on Amazon' : 'as a test: it shows what it would change and changes nothing'}`,
        args: { id, mode: live ? 'live' : 'dry_run' },
        auto: !live,
      };
    },
    async execute(ctx, a) {
      return advertisingService.runRuleNow(ctx.userId, Number(a['id']), a['mode'] === 'live' ? 'live' : 'dry_run');
    },
  },

  autopilot: {
    async prepare(ctx, a) {
      const s = await autopilotRepository.getSettings(ctx.dbName, ctx.marketplaceId).catch(() => null);
      if (!s || s.mode === 'off') throw new ToolRefused('Autopilot is not set up on this marketplace. It is set up on the Autopilot page.');
      const action = String(a['action']);
      if (action === 'pause') {
        if (s.paused_at != null) throw new ToolRefused('Autopilot is already paused.');
        return { summary: 'Pause Autopilot (its strategies and schedules switch off)', args: { action }, auto: true };
      }
      if (action === 'resume') {
        if (s.paused_at == null) throw new ToolRefused('Autopilot is not paused.');
        return { summary: 'Resume Autopilot', args: { action } };
      }
      const planId = Number(a['plan_id']);
      const plan = await autopilotRepository.getPlanById(ctx.dbName, planId);
      if (!plan || plan.marketplace_id !== ctx.marketplaceId) throw new ToolRefused('That plan was not found. Use list_automations.');
      return { summary: `Approve and apply Autopilot plan #${planId}`, args: { action, plan_id: planId } };
    },
    async execute(ctx, a) {
      if (a['action'] === 'pause') return autopilotService.pause(ctx.userId, ctx.marketplaceId, 'Paused by a Bid Bison admin');
      if (a['action'] === 'resume') { await autopilotService.resume(ctx.userId, ctx.marketplaceId); return { message: 'Autopilot resumed.' }; }
      return autopilotService.activatePlan(ctx.userId, Number(a['plan_id']), ctx.dbName);
    },
  },

  undo_change: {
    async prepare(ctx, a) {
      const id = Number(a['change_id']);
      const row = await changeEventRepository.getById(ctx.dbName, id);
      if (!row || row.marketplace_id !== ctx.marketplaceId) throw new ToolRefused('That change was not found. Use recent_changes.');
      if (row.status === 'undone') throw new ToolRefused('That change was already undone.');
      const what = `${row.entity_type.replace(/_/g, ' ')} "${row.entity_label ?? row.entity_id ?? ''}"`;
      const line = row.field === 'created'
        ? `Undo adding ${what} (${row.entity_type.startsWith('negative') ? 'it is removed, permanent on Amazon' : 'it is paused'})`
        : row.field === 'strategy'
          ? `Undo the strategy switch on ${what}: back to ${row.old_value ?? 'the previous preset'}`
          : `Undo the ${row.field} change on ${what}: back from ${row.new_value ?? '?'} to ${row.old_value ?? '?'}`;
      return {
        summary: line,
        args: { change_id: id },
      };
    },
    async execute(ctx, a) {
      const out = await changeUndoService.undo(ctx.dbName, ctx.userId, ctx.marketplaceId, Number(a['change_id']));
      return { message: out.message };
    },
  },

  refresh_data: {
    async prepare(_ctx, a) {
      const what = String(a['what']);
      if (!['campaigns', 'orders', 'bids'].includes(what)) throw new ToolRefused('Pick campaigns, orders or bids.');
      return { summary: `Fetch fresh ${what} from Amazon now (changes nothing on Amazon)`, args: { what }, auto: true };
    },
    async execute(ctx, a) {
      if (a['what'] === 'campaigns') await advertisingService.triggerCampaignSync(ctx.userId, ctx.marketplaceId);
      else if (a['what'] === 'orders') await advertisingService.triggerOrderSync(ctx.userId, ctx.marketplaceId);
      else await advertisingService.backfillKeywordBids(ctx.userId, { marketplace_id: ctx.marketplaceId });
      return { message: `Started. Fresh ${a['what']} should show in a few minutes.` };
    },
  },
};

// ─── helpers for the extra changes ───────────────────────────────────────────

const BID_STRATEGY_WORDS: Record<string, string> = {
  LEGACY_FOR_SALES: 'dynamic, down only', AUTO_FOR_SALES: 'dynamic, up and down', MANUAL: 'fixed bids',
};
const PLACEMENT_WORDS: Record<string, string> = {
  PLACEMENT_TOP: 'top of search', PLACEMENT_REST_OF_SEARCH: 'rest of search', PLACEMENT_PRODUCT_PAGE: 'product pages',
};
const TYPE_OF_AD: Record<string, string> = { SPONSORED_PRODUCTS: 'SP', SPONSORED_BRANDS: 'SB', SPONSORED_DISPLAY: 'SD' };

function adTypeOfCampaign(m: RowDataPacket | Record<string, unknown>): string {
  const t = String(m['ad_type'] ?? '').toUpperCase();
  return t.includes('BRAND') ? 'SB' : t.includes('DISPLAY') ? 'SD' : 'SP';
}

/** Amazon's portfolio reply ({ portfolios: { success, error } }) as a mutation summary. */
export function portfolioOutcome(raw: unknown): { actions: Array<{ status: string; error: string | null }> } {
  const p = ((raw ?? {}) as Record<string, unknown>)['portfolios'] as Record<string, unknown> | undefined;
  const errs = ((p?.['error'] as Array<Record<string, unknown>>) ?? []);
  const ok = ((p?.['success'] as unknown[]) ?? []).length;
  const msg = (e: Record<string, unknown>): string => {
    const first = ((e['errors'] as Array<Record<string, unknown>>) ?? [])[0];
    return String(first?.['errorValue'] ? JSON.stringify(first['errorValue']).slice(0, 200) : e['message'] ?? 'Amazon refused it.');
  };
  if (!ok && !errs.length) return { actions: [{ status: 'success', error: null }] };
  return { actions: [...new Array(ok).fill({ status: 'success', error: null }), ...errs.map((e) => ({ status: 'failed', error: msg(e) }))] };
}

async function campaignMeta(ctx: ToolContext, cid: string): Promise<RowDataPacket> {
  const meta = (await advertisingRepository.listAllCampaignsMeta(ctx.dbName, { marketplace_id: ctx.marketplaceId }))
    .find((m) => String(m['campaign_id']) === cid);
  if (!meta) throw new ToolRefused(`Campaign ${cid} was not found in this account. Use list_campaigns to get real ids.`);
  return meta;
}

async function strategyById(ctx: ToolContext, id: number): Promise<Record<string, unknown>> {
  const list = await rulePresetService.listActiveStrategies(ctx.userId, ctx.marketplaceId);
  const s = (list.records as Array<Record<string, unknown>>).find((r) => Number(r['id']) === id);
  if (!s) throw new ToolRefused('That AI strategy was not found. Use list_automations.');
  const owned = await autopilotRepository.listOwnMasterIds(ctx.dbName, ctx.marketplaceId).catch(() => new Set<number>());
  if (owned.has(id)) throw new ToolRefused('Autopilot runs this strategy. Change Autopilot instead (pause it, or its settings on the Autopilot page).');
  return s;
}

/** Target ACoS, break-even and bid limits for a preset, checked. Pure, for the tests. */
export function presetParams(a: Record<string, unknown>, needsBreakEven: boolean): { target_acos: number; break_even?: number; bid_floor?: number; bid_ceiling?: number } {
  const t = Number(a['target_acos']);
  if (!(t > 0 && t <= 200)) throw new ToolRefused('Target ACoS must be a percent between 1 and 200.');
  const out: { target_acos: number; break_even?: number; bid_floor?: number; bid_ceiling?: number } = { target_acos: r2(t) };
  const be = a['break_even_acos'] ?? a['break_even'];
  if (needsBreakEven) {
    if (!(Number(be) > 0)) throw new ToolRefused('This preset needs the break-even ACoS (the ACoS at which a sale makes no profit). Ask the admin for it.');
    out.break_even = r2(Number(be));
  }
  if (a['bid_floor'] != null && Number(a['bid_floor']) > 0) out.bid_floor = r2(Number(a['bid_floor']));
  if (a['bid_ceiling'] != null && Number(a['bid_ceiling']) > 0) out.bid_ceiling = r2(Number(a['bid_ceiling']));
  if (out.bid_floor != null && out.bid_ceiling != null && out.bid_floor >= out.bid_ceiling) throw new ToolRefused('The bid floor must be below the bid ceiling.');
  return out;
}

/** How a finished change went, from the app's own mutation summary, in one line. */
export function outcomeLine(result: unknown): { ok: boolean; text: string } {
  const r = (result ?? {}) as { affected_count?: number; failed_count?: number; actions?: Array<{ status?: string; error?: string | null }>; message?: unknown };
  if (r.affected_count == null && r.failed_count == null && !r.actions?.length) {
    return { ok: true, text: typeof r.message === 'string' && r.message ? noEmDash(r.message) ?? 'Done.' : 'Done.' };
  }
  const failed = Number(r.failed_count ?? (r.actions ?? []).filter((x) => x.status === 'failed').length);
  const done = Number(r.affected_count ?? (r.actions ?? []).filter((x) => x.status !== 'failed').length);
  const firstErr = (r.actions ?? []).find((x) => x.status === 'failed')?.error;
  if (failed && !done) return { ok: false, text: `Amazon did not accept it${firstErr ? `: ${firstErr}` : '.'}` };
  if (failed) return { ok: true, text: `${done} done, ${failed} not accepted by Amazon${firstErr ? ` (${firstErr})` : ''}.` };
  return { ok: true, text: `Done. ${done} change(s) applied on Amazon.` };
}

