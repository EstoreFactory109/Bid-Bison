/**
 * onboarding-automation.service.ts — the one place a seller's "let it run itself" answer
 * is turned into configuration.
 *
 * Asked twice, answered once. New accounts meet it as a step in the onboarding wizard,
 * between picking an ad profile and choosing a plan; accounts that existed before the
 * feature meet it as a one-time prompt. Both call `apply()`, so the two paths cannot drift
 * into configuring different things.
 *
 * WHAT IT WRITES, and what it deliberately does not:
 *   - autopilot_settings for the marketplace, with mode 'auto'. The wizard offers only
 *     "run it myself" or "automate it" — there is no third, quieter setting where plans are
 *     prepared and then wait for an approval the seller was never told to give.
 *   - one inventory ("stock") master rule covering every product, if asked for.
 *   - the answer and, where given, the beta consent, on the users row.
 *
 * It does NOT create keyword-harvesting rules. Harvesting is driven from the weekly plan,
 * so the seller's thresholds are stored on the settings row and the planner reads them —
 * writing a second, independent harvest rule here would give the account two things
 * harvesting the same search terms on different schedules.
 *
 * UNITS: target_acos is PERCENT. bid_floor / bid_ceiling are the MARKETPLACE'S currency.
 * Days of stock are days of cover, not units in hand.
 */
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { autopilotService, defaultBidLimits, normalizeAsins } from './autopilot.service.js';
import { validateSettings } from '../utils/autopilot-guard.util.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { STOCK_RULE_NAME, STOCK_RULE_NAMES } from '../constants/automation-rule-names.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { DEFAULT_STOCK_BID_BANDS, DEFAULT_STOCK_PAUSE_DAYS, DEFAULT_STOCK_RESUME_DAYS, summarizeStockRule } from '../utils/stock-rule.util.js';
import { logger } from '../utils/logger.js';
import { INTERNAL_USER_TYPES, USER_TYPE } from '../constants/user-types.js';
import type { ResultSetHeader } from 'mysql2/promise';

/**
 * Bump this when the disclaimer wording changes. Consent is consent to the text that was on
 * screen; a stored row saying only "agreed" cannot answer "agreed to what?" a year later.
 */
export const AUTOMATION_CONSENT_VERSION = '2026-10-beta-1';

/** How long a dismissed prompt stays away. Long enough not to nag, short enough to return. */
export const PROMPT_SNOOZE_SECONDS = 24 * 60 * 60;

export interface AutomationChoiceInput {
  choice: 'auto' | 'manual';
  marketplace_id?: string;
  accepted_beta_terms?: boolean;
  /**
   * How Autopilot runs once on: 'auto' changes bids itself, 'suggest' prepares a plan and
   * waits for the seller's OK. Defaults to 'auto'. The Autopilot setup dialog offers both,
   * and says plainly which one needs an approval.
   */
  mode?: 'auto' | 'suggest';
  /** Products to manage (ASINs); empty or absent means every product. */
  included_asins?: string[] | null;
  /** Most Autopilot's campaigns may spend per calendar month, marketplace currency. Null = no limit. */
  monthly_budget_cap?: number | null;
  /** At the cap: pause the campaigns (true) or drop them to the minimum budget (false, default). */
  pause_at_cap?: boolean;

  /** Autopilot — percent and marketplace currency. */
  target_acos?: number | null;
  break_even_acos?: number | null;
  bid_floor?: number | null;
  bid_ceiling?: number | null;
  aggressiveness?: 'conservative' | 'balanced' | 'aggressive';

  /** Keyword harvesting and negation. */
  harvesting_enabled?: boolean;
  harvest_min_clicks?: number | null;
  harvest_max_acos_multiple?: number | null;
  negation_enabled?: boolean;
  negation_min_clicks_no_sale?: number | null;
  negation_match_type?: 'NEGATIVE_EXACT' | 'NEGATIVE_PHRASE';

  /** Stock rules — days of COVER, matching the stock-rules page. */
  stock_rules_enabled?: boolean;
  stock_pause_below_days?: number | null;
  stock_resume_at_days?: number | null;
}

export interface AutomationChoiceResult {
  choice: 'auto' | 'manual';
  autopilot_configured: boolean;
  stock_rule_id: number | null;
  warnings: string[];
}

/** The stock rule this service creates, so a later run can recognise its own work. */
// Carries the "(by Bid Bison AI)" suffix so the seller can tell it from a stock rule they
// wrote themselves; the lookup below also accepts the name used before that existed.
// See constants/automation-rule-names.ts.

function nowSec(): number {
  return Math.floor(Date.now() / 1000);
}

export const onboardingAutomationService = {
  /**
   * Whether this account still owes an answer. Drives the one-time prompt for accounts
   * that signed up before the step existed.
   */
  async needsPrompt(userId: string): Promise<boolean> {
    const user = await userRepository.findById(userId);
    if (!user) return false;

    // Only accounts that actually run their own advertising are asked.
    //
    // PageIndex — where the prompt is mounted — is the shell for admins and agencies as
    // well as sellers, so without this an admin opening Manage Users would be asked to set
    // a target ACoS for campaigns they do not have, and an agency would be asked about its
    // own marketplace rather than its clients'. Both are nonsense, and both are the kind of
    // dialog people learn to dismiss without reading.
    const type = Number(user.user_type ?? 0);
    if (INTERNAL_USER_TYPES.includes(type) || type === USER_TYPE.ROLE_USER) return false;

    // Nor a client an agency manages. Their rules and strategies are broadcast to them from
    // the agency's console, so a client switching Autopilot on for themselves would put two
    // things in charge of the same campaigns — and the agency, who is accountable for the
    // account, would not have been asked. The same accounts are already held apart by
    // subscriptionStatusMiddleware and by the ops digest, for the same reason.
    if (Number(user.parent ?? 0) !== 0) return false;

    if (user.automation_prompted_at != null) return false;

    // Closed without answering: come back tomorrow, not on the next page they open.
    const snoozed = user.automation_prompt_snoozed_at;
    if (snoozed != null && nowSec() - Number(snoozed) < PROMPT_SNOOZE_SECONDS) return false;

    return true;
  },

  /** The seller closed the dialog without choosing. Not an answer — just not now. */
  async snooze(userId: string): Promise<void> {
    await userRepository.snoozeAutomationPrompt(userId);
  },

  async apply(userId: string, input: AutomationChoiceInput): Promise<AutomationChoiceResult> {
    const warnings: string[] = [];

    // "I'll do it myself" is a complete answer. Record it and write nothing else — an
    // account that opted out must not be left with half-configured automation.
    if (input.choice === 'manual') {
      await userRepository.setAutomationChoice(userId, 'manual');
      return { choice: 'manual', autopilot_configured: false, stock_rule_id: null, warnings };
    }

    if (!input.accepted_beta_terms) {
      throw new Error('The beta terms must be accepted before automation can be switched on.');
    }
    const marketplaceId = String(input.marketplace_id ?? '').trim();
    if (!marketplaceId) throw new Error('marketplace_id is required to switch automation on.');

    const merged = {
      target_acos:     input.target_acos ?? null,
      break_even_acos: input.break_even_acos ?? null,
      bid_floor:       input.bid_floor ?? null,
      bid_ceiling:     input.bid_ceiling ?? null,
    };
    if (input.monthly_budget_cap != null && !(Number(input.monthly_budget_cap) > 0)) {
      throw new Error('The monthly budget must be greater than 0.');
    }
    const includedAsins = Array.isArray(input.included_asins) ? normalizeAsins(input.included_asins) : [];
    if (Array.isArray(input.included_asins) && input.included_asins.length > 0 && includedAsins.length === 0) {
      throw new Error('Those do not look like Amazon ASINs. An ASIN has 10 letters and numbers, like B0C1234567.');
    }

    const { dbName } = await autopilotService.resolveDb(userId);

    // "Let the AI set my bid limits": a blank floor or ceiling gets the same default the
    // Autopilot page uses (marketplace minimum, and three times the account's own average
    // click cost). A limit the seller did type is kept exactly as typed.
    if (merged.bid_floor == null || merged.bid_ceiling == null) {
      const stats = await autopilotService.bidStats(dbName, marketplaceId).catch(() => null);
      const d = defaultBidLimits(stats, getBidLimits(marketplaceId), merged.target_acos);
      if (merged.bid_floor == null) merged.bid_floor = d.bid_floor;
      if (merged.bid_ceiling == null) merged.bid_ceiling = Math.max(d.bid_ceiling, merged.bid_floor * 2);
    }
    const check = validateSettings(merged, getBidLimits(marketplaceId));
    if (!check.ok) throw new Error(check.errors.join(' '));

    // Settings first. If the stock rule fails afterwards the account still has working bid
    // automation and a warning, rather than an answer recorded against nothing.
    await autopilotRepository.upsertSettings(dbName, marketplaceId, {
      mode: input.mode === 'suggest' ? 'suggest' : 'auto',
      ...merged,
      included_asins: includedAsins,
      monthly_budget_cap: input.monthly_budget_cap == null ? null : Number(input.monthly_budget_cap),
      pause_at_cap: input.pause_at_cap === true,
      ...(input.aggressiveness ? { aggressiveness: input.aggressiveness } : {}),
      harvesting_enabled: input.harvesting_enabled ?? true,
      negation_enabled:   input.negation_enabled ?? true,
      harvest_min_clicks:          input.harvest_min_clicks ?? null,
      harvest_max_acos_multiple:   input.harvest_max_acos_multiple ?? null,
      negation_min_clicks_no_sale: input.negation_min_clicks_no_sale ?? null,
      negation_match_type:         input.negation_match_type ?? null,
    });

    let stockRuleId: number | null = null;
    try {
      const synced = await this.syncStockRule(dbName, marketplaceId, {
        enabled: input.stock_rules_enabled === true,
        pauseBelowDays: input.stock_pause_below_days ?? DEFAULT_STOCK_PAUSE_DAYS,
        // Left out = the default; an explicit null = "as soon as it clears the pause level".
        resumeAtDays:   input.stock_resume_at_days === undefined ? DEFAULT_STOCK_RESUME_DAYS : input.stock_resume_at_days,
      });
      stockRuleId = synced.id;
      if (synced.warning) warnings.push(synced.warning);
    } catch (err) {
      // Not fatal. The seller said yes to three things; failing all of them because one
      // table misbehaved would be a worse answer than delivering two and saying so.
      const message = err instanceof Error ? err.message : String(err);
      logger.warn(`onboarding-automation: stock rule failed userId=${userId} mkt=${marketplaceId}: ${message}`);
      if (input.stock_rules_enabled) warnings.push('Bid automation is on, but the stock rule could not be saved. You can add it from Automation → Stock Rules.');
    }

    await userRepository.setAutomationChoice(userId, 'auto', { version: AUTOMATION_CONSENT_VERSION });
    void autopilotService.syncAdminFlag(userId, dbName);

    // The first plan. saveSettings would normally enqueue this on the off→auto transition,
    // but this path writes the settings row directly, so the trigger is fired here instead.
    await autopilotService.enqueueFirstPlan(userId, dbName).catch((err: Error) =>
      logger.warn(`onboarding-automation: first-plan enqueue failed userId=${userId}: ${err.message}`));

    return { choice: 'auto', autopilot_configured: true, stock_rule_id: stockRuleId, warnings };
  },

  /**
   * The stock rule Autopilot's settings show: its own ("Stock guard (by Bid Bison AI)"),
   * else a switched-on rule the seller made for every product (which covers the same ground,
   * so Autopilot never adds its own beside it). Null when there is neither.
   */
  async stockRule(dbName: string, marketplaceId: string): Promise<AutopilotStockRule | null> {
    const rules = await advertisingRepository.listStockRulesWithSubs(dbName, marketplaceId);
    const own = ownStockRule(rules);
    if (own && own.rule_status === 'ACTIVE') return own;
    return sellerAllProductsRule(rules) ?? own;
  },

  /**
   * Makes Autopilot's stock rule match the seller's answer (setup and Change settings):
   *   - on, own rule exists: its pause / back-on levels are updated IN PLACE (same sub-rule, so
   *     the guard keeps its paused ads) and it is switched on. Setup used to return the existing
   *     rule untouched, so levels typed a second time were silently ignored (THI THU HA CAN).
   *   - on, no own rule: created, unless a switched-on rule of the seller's covers every product.
   *   - off: Autopilot's own rule is switched off. A seller's own rule is never touched.
   */
  async syncStockRule(
    dbName: string, marketplaceId: string,
    opts: { enabled: boolean; pauseBelowDays: number; resumeAtDays: number | null },
  ): Promise<{ id: number | null; warning?: string }> {
    if (opts.enabled) {
      if (!(opts.pauseBelowDays > 0)) throw new Error('The days of stock to pause at must be more than 0.');
      if (opts.resumeAtDays != null && opts.resumeAtDays <= opts.pauseBelowDays) {
        throw new Error('Ads must come back at more days of stock than they pause at.');
      }
    }
    const pool = getTenantPool(dbName);
    const rules = await advertisingRepository.listStockRulesWithSubs(dbName, marketplaceId);
    const own = ownStockRule(rules);
    if (!opts.enabled) {
      if (own && own.rule_status === 'ACTIVE') {
        await pool.query(`UPDATE master_rule_data SET rule_status = 'INACTIVE', updated_at = ? WHERE id = ?`, [nowSec(), own.id]);
      }
      return { id: null };
    }
    if (!own || own.rule_status !== 'ACTIVE') {
      const seller = sellerAllProductsRule(rules);
      if (seller) {
        return {
          id: seller.id,
          warning: `Your stock rule "${seller.name}" already covers every product, so Autopilot uses it. Change its levels on the Stock Rules page.`,
        };
      }
    }
    if (!own) return { id: await createStockRule(dbName, marketplaceId, opts) };

    const ts = nowSec();
    const { criteria, negative } = stockLevelCriteria(opts.pauseBelowDays, opts.resumeAtDays);
    await pool.query(
      `UPDATE rule_management SET criteria = ?, negative_criteria = ?, rule_status = 'ACTIVE', updated_at = ?
        WHERE master_rule_id = ? AND rule_type = 'products'`,
      [JSON.stringify(criteria), JSON.stringify(negative), ts, own.id],
    );
    await pool.query(`UPDATE master_rule_data SET rule_status = 'ACTIVE', updated_at = ? WHERE id = ?`, [ts, own.id]);
    return { id: own.id };
  },
};

export interface AutopilotStockRule {
  id: number;
  name: string;
  /** Autopilot's own rule (true), or a rule the seller made for every product (false). */
  owned: boolean;
  rule_status: string;
  pause_below_days: number | null;
  resume_at_days: number | null;
}

type StockRuleRow = Awaited<ReturnType<typeof advertisingRepository.listStockRulesWithSubs>>[number];

/** Pause below / back on at, as the guard and the Stock Rules page read them. */
function stockLevelCriteria(pauseBelowDays: number, resumeAtDays: number | null) {
  return {
    criteria: [{ attribute: 'days_of_stock', operator: '<', value: pauseBelowDays }],
    // Empty rather than a guessed figure: the Stock Rules page treats no resume criterion as
    // "ads come back as soon as stock is no longer below the pause level".
    negative: resumeAtDays == null ? [] : [{ attribute: 'days_of_stock', operator: '>=', value: resumeAtDays }],
  };
}

/** Autopilot's own stock rule on this marketplace (current or legacy name), on or off. */
function ownStockRule(rules: StockRuleRow[]): AutopilotStockRule | null {
  const rule = rules.find((r) => STOCK_RULE_NAMES.includes(String(r.name ?? '')));
  return rule ? toStockRule(rule, true) : null;
}

/**
 * A switched-on stock rule the seller made for every product. A switched-off one protects
 * nothing, so the seller who asked Autopilot for stock rules would be left with none.
 */
function sellerAllProductsRule(rules: StockRuleRow[]): AutopilotStockRule | null {
  const rule = rules.find((r) => !STOCK_RULE_NAMES.includes(String(r.name ?? '')) && r.rule_status === 'ACTIVE'
    && summarizeStockRule(r.subs as Record<string, unknown>[]).scope === 'all');
  return rule ? toStockRule(rule, false) : null;
}

function toStockRule(r: StockRuleRow, owned: boolean): AutopilotStockRule {
  const sum = summarizeStockRule(r.subs as Record<string, unknown>[]);
  return {
    id: Number(r.id), name: String(r.name ?? ''), owned, rule_status: String(r.rule_status ?? ''),
    pause_below_days: sum.pause_below_days, resume_at_days: sum.resume_at_days,
  };
}

/**
 * Creates the inventory master rule, shaped exactly like the one the Stock Rules page
 * writes — `rule_type: 'inventory'` on the master with a single 'products' sub-rule — so
 * the same worker, logs and history serve both, and the seller can edit it there afterwards.
 *
 * Scope is every product: an empty campaign_list and asin_included is how that page spells
 * "all", and at onboarding there are no campaigns synced yet to pick from anyway.
 */
async function createStockRule(
  dbName: string,
  marketplaceId: string,
  opts: { pauseBelowDays: number; resumeAtDays: number | null },
): Promise<number> {
  // Called by syncStockRule only, after it found no rule of Autopilot's and no switched-on
  // rule of the seller's for every product (That Mouse had two identical stock rules, both on).
  const pool = getTenantPool(dbName);
  const ts = nowSec();
  const [master] = await pool.query<ResultSetHeader>(
    // No advertising_type column on master_rule_data — see the note in autopilot.service.
    `INSERT INTO master_rule_data
       (name, rule_type, rule_mode, rule_status, schedule_type,
        marketplace_id, campaign_list, created_at, updated_at)
     VALUES (?, 'inventory', 'auto-run', 'ACTIVE', 'daily', ?, '{}', ?, ?)`,
    [STOCK_RULE_NAME, marketplaceId, ts, ts],
  );
  const masterId = master.insertId;

  const { criteria, negative } = stockLevelCriteria(opts.pauseBelowDays, opts.resumeAtDays);

  await pool.query(
    `INSERT INTO rule_management
       (master_rule_id, rule_name, rule_type, bid_change_type, campaign_list,
        asin_included, criteria, negative_criteria, filtered_by, time_periods,
        rule_status, marketplace_id, created_at, updated_at)
     VALUES (?, ?, 'products', 'paused', '{}', '[]', ?, ?, ?, '[]', 'ACTIVE', ?, ?, ?)`,
    // The default max bid bands (75% of the bid under 30 days, 50% under 14), in filtered_by
    // like the Stock Rules page writes them.
    [masterId, STOCK_RULE_NAME, JSON.stringify(criteria), JSON.stringify(negative),
      JSON.stringify({ max_bid_bands: DEFAULT_STOCK_BID_BANDS }), marketplaceId, ts, ts],
  );

  return masterId;
}
