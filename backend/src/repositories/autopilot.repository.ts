/**
 * autopilot.repository.ts
 *
 * SQL for `autopilot_settings` and `autopilot_plans` — and nothing else.
 *
 * Deliberately NOT part of advertising.repository.ts, which is already 4,600 lines. It
 * also deliberately carries no snapshot query: everything the planner needs already
 * exists there (`getCampaignMetricsSnapshot`, `listAllCampaignsMeta`) and in
 * rulePresetService.listActiveStrategies(). Adding a fourth, parallel aggregate here
 * would be a second source of truth for the same numbers.
 *
 * UNITS: target_acos / break_even_acos are PERCENT; bid_floor / bid_ceiling are currency.
 *
 * Reads degrade to null/empty on failure, matching the house style — with ONE exception
 * called out on getSettings, where swallowing the error would be actively harmful.
 */

import { getTenantPool } from '../lib/tenant-db.js';
import {
  HARVEST_RULE_NAMES,
  nameInClause,
} from '../constants/automation-rule-names.js';
import { advertisingRepository } from './advertising.repository.js';
import { autopilotStockRule } from '../utils/stock-rule.util.js';
import { logger } from '../utils/logger.js';
import type { Pool, RowDataPacket, ResultSetHeader } from 'mysql2/promise';
import type {
  AutopilotSettings,
  AutopilotMode,
  Aggressiveness,
  PlanStatus,
  PlanSource,
  PlanTrigger,
  SafetyDetail,
} from '../types/autopilot.types.js';
import { raisesStoppedFrom, type SafetyMark } from '../utils/autopilot-guard.util.js';
import { GOAL_TYPES, type GoalType, type ProductOverride, type UpcomingEvent } from '../types/autopilot.types.js';
import { DEFAULT_GROWTH_STEP_PCT, DEFAULT_LOCK_DAYS, DEFAULT_MAX_STEP_PCT, type GoalFields } from '../utils/autopilot-goal.util.js';
import { nowSec } from '../utils/time.util.js';
import { negateLogSql } from '../utils/harvest-log.util.js';
import { chunk } from '../utils/number.util.js';
import { emptyHarvestDestinationIndex, type HarvestDestinationIndex } from '../utils/harvest-destination.util.js';
import {
  HARVEST_KEYWORD_AD_GROUP,
  HARVEST_TARGET_AD_GROUP,
  harvestCampaignName,
  type HarvestCampaignRef,
} from '../utils/harvest-campaign.util.js';
import { unixSecondsSql } from '../utils/sql-time.util.js';

/**
 * (campaign, ad group, ASIN) of Sponsored Products ads, by campaign or by ASIN, from the two
 * places that know: the synced product ads and the advertised-product report (which also
 * covers ads the product-ad sync has not reached yet). ASINs upper-case. Never throws.
 */
async function productAdRows(
  pool: Pool,
  marketplaceId: string,
  by: 'campaign_id' | 'asin',
  values: string[],
): Promise<Array<{ campaign_id: string; ad_group_id: string; asin: string }>> {
  if (!values.length) return [];
  const wanted = by === 'asin' ? values.map((v) => v.toUpperCase()) : values.map(String);
  const adsCol = by === 'asin' ? 'UPPER(asin)' : 'campaign_id';
  const reportCol = by === 'asin' ? 'UPPER(advertised_asin)' : 'campaign_id';
  const rows = await readIn(pool,
    `SELECT DISTINCT campaign_id, ad_group_id, UPPER(asin) AS asin FROM advertising_product_ads
      WHERE marketplace_id = ? AND ${adsCol} IN (%IN%) AND NULLIF(asin, '') IS NOT NULL
     UNION
     SELECT DISTINCT campaign_id, ad_group_id, UPPER(advertised_asin) AS asin FROM sp_advertised_product_report
      WHERE marketplace_id = ? AND ${reportCol} IN (%IN%) AND NULLIF(advertised_asin, '') IS NOT NULL`,
    marketplaceId, wanted, 2);
  return rows
    .filter((r) => r['campaign_id'] && r['asin'])
    .map((r) => ({ campaign_id: String(r['campaign_id']), ad_group_id: String(r['ad_group_id'] ?? ''), asin: String(r['asin']) }));
}

/**
 * Runs `sql` with its `%IN%` placeholder(s) filled with `values` in chunks of 500, each
 * placeholder preceded by the marketplace id (`repeats` = how many `marketplace_id = ? AND
 * x IN (%IN%)` pairs the statement has). Rows of every chunk; a failed chunk reads as none.
 */
async function readIn(pool: Pool, sql: string, marketplaceId: string, values: string[], repeats = 1): Promise<RowDataPacket[]> {
  const out: RowDataPacket[] = [];
  for (const part of chunk(values, 500)) {
    const marks = part.map(() => '?').join(',');
    const params: unknown[] = [];
    for (let i = 0; i < repeats; i++) params.push(marketplaceId, ...part);
    const [rows] = await pool.query<RowDataPacket[]>(sql.split('%IN%').join(marks), params)
      .catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    out.push(...(rows as RowDataPacket[]));
  }
  return out;
}

function safeJsonArray(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.map(String);
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed.map(String) : [];
  } catch {
    return [];
  }
}

/** A JSON array column of objects; anything unreadable reads as empty. */
function safeJsonObjects<T>(raw: unknown): T[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed.filter((x) => x && typeof x === 'object') as T[] : [];
  } catch {
    return [];
  }
}

function parseSafetyDetail(raw: unknown): SafetyDetail | null {
  if (raw == null || raw === '') return null;
  try {
    const v = JSON.parse(String(raw)) as SafetyDetail;
    return v && typeof v === 'object' ? v : null;
  } catch {
    return null;
  }
}

function toSettings(row: RowDataPacket): AutopilotSettings {
  return {
    id:                  Number(row['id']),
    marketplace_id:      String(row['marketplace_id']),
    mode:                (String(row['mode'] ?? 'off') as AutopilotMode),
    target_acos:         row['target_acos'] == null ? null : Number(row['target_acos']),
    break_even_acos:     row['break_even_acos'] == null ? null : Number(row['break_even_acos']),
    bid_floor:           row['bid_floor'] == null ? null : Number(row['bid_floor']),
    bid_ceiling:         row['bid_ceiling'] == null ? null : Number(row['bid_ceiling']),
    aggressiveness:      (String(row['aggressiveness'] ?? 'balanced') as Aggressiveness),
    max_actions_per_run: Number(row['max_actions_per_run'] ?? 200),
    max_bid_change_pct:  Number(row['max_bid_change_pct'] ?? 25),
    excluded_campaigns:  safeJsonArray(row['excluded_campaigns']),
    harvesting_enabled:  Number(row['harvesting_enabled'] ?? 1) === 1,
    negation_enabled:    Number(row['negation_enabled'] ?? 1) === 1,
    harvest_min_clicks:          row['harvest_min_clicks'] == null ? null : Number(row['harvest_min_clicks']),
    harvest_max_acos_multiple:   row['harvest_max_acos_multiple'] == null ? null : Number(row['harvest_max_acos_multiple']),
    negation_min_clicks_no_sale: row['negation_min_clicks_no_sale'] == null ? null : Number(row['negation_min_clicks_no_sale']),
    negation_match_type:         row['negation_match_type'] == null ? null : String(row['negation_match_type']),
    dayparting_enabled:  Number(row['dayparting_enabled'] ?? 0) === 1,
    dayparting_min_mult: Number(row['dayparting_min_mult'] ?? 0.6),
    dayparting_max_mult: Number(row['dayparting_max_mult'] ?? 1.4),
    dayparting_last_planned_at: row['dayparting_last_planned_at'] == null ? null : Number(row['dayparting_last_planned_at']),
    last_planned_at:     row['last_planned_at'] == null ? null : Number(row['last_planned_at']),
    paused_at:           row['paused_at'] == null ? null : Number(row['paused_at']),
    paused_reason:       row['paused_reason'] == null ? null : String(row['paused_reason']),
    included_asins:      safeJsonArray(row['included_asins']).map((a) => a.toUpperCase()),
    monthly_budget_cap:  row['monthly_budget_cap'] == null ? null : Number(row['monthly_budget_cap']),
    pause_at_cap:        Number(row['pause_at_cap'] ?? 0) === 1,
    budget_raises_month: row['budget_raises_month'] == null ? null : String(row['budget_raises_month']),
    safety_state:        row['safety_state'] === 'raises_stopped' || row['safety_state'] === 'paused' ? row['safety_state'] : null,
    safety_since:        row['safety_since'] == null ? null : Number(row['safety_since']),
    safety_clear_since:  row['safety_clear_since'] == null ? null : Number(row['safety_clear_since']),
    safety_detail:       parseSafetyDetail(row['safety_detail']),
    created_at:          row['created_at'] == null ? null : Number(row['created_at']),
    goal_type:           GOAL_TYPES.includes(String(row['goal_type'] ?? '') as GoalType) ? String(row['goal_type']) as GoalType : 'ACOS',
    goal_value:          row['goal_value'] == null ? null : Number(row['goal_value']),
    growth_max_acos:     row['growth_max_acos'] == null ? null : Number(row['growth_max_acos']),
    client_notes:        row['client_notes'] == null || row['client_notes'] === '' ? null : String(row['client_notes']),
    upcoming_events:     safeJsonObjects<UpcomingEvent>(row['upcoming_events']),
    do_not_advertise:    safeJsonArray(row['do_not_advertise']).map((a) => a.toUpperCase()),
    protected_campaigns: safeJsonArray(row['protected_campaigns']),
    product_overrides:   safeJsonObjects<ProductOverride>(row['product_overrides']),
    lock_days:           row['lock_days'] == null ? DEFAULT_LOCK_DAYS : Number(row['lock_days']),
    growth_step_pct:     row['growth_step_pct'] == null ? DEFAULT_GROWTH_STEP_PCT : Number(row['growth_step_pct']),
    allow_budget_changes:      Number(row['allow_budget_changes'] ?? 0) === 1,
    allow_placement_changes:   Number(row['allow_placement_changes'] ?? 0) === 1,
    allow_new_campaigns:       Number(row['allow_new_campaigns'] ?? 0) === 1,
    max_budget_step_pct:       row['max_budget_step_pct'] == null ? DEFAULT_MAX_STEP_PCT : Number(row['max_budget_step_pct']),
    max_placement_step_pct:    row['max_placement_step_pct'] == null ? DEFAULT_MAX_STEP_PCT : Number(row['max_placement_step_pct']),
    new_campaign_daily_budget: row['new_campaign_daily_budget'] == null ? null : Number(row['new_campaign_daily_budget']),
  };
}

export interface AutopilotPlanRow {
  id:                    number;
  marketplace_id:        string;
  status:                PlanStatus;
  source:                PlanSource | null;
  trigger:               PlanTrigger | null;
  snapshot:              string | null;
  raw_plan:              string | null;
  validated_plan:        string | null;
  rejections:            string | null;
  applied_master_ids:    number[];
  superseded_master_ids: number[];
  model:                 string | null;
  input_tokens:          number | null;
  output_tokens:         number | null;
  error:                 string | null;
  created_at:            number | null;
  staged_at:             number | null;
  applied_at:            number | null;

  // ── Derived in SQL by listPlans only, so the Plans screen can split by feature without
  // the plan blobs crossing the wire. Absent on every other read.
  assignment_count?:      number | null;
  summary?:               string | null;
  harvest_enabled?:       boolean | null;
  harvest_min_clicks?:    number | null;
  harvest_acos_multiple?: number | null;
  harvest_campaigns?:     number | null;
  negation_enabled?:      boolean | null;
  negation_min_clicks?:   number | null;
  negation_match_type?:   string | null;
}

function toPlan(row: RowDataPacket): AutopilotPlanRow {
  return {
    id:                    Number(row['id']),
    marketplace_id:        String(row['marketplace_id']),
    status:                String(row['status']) as PlanStatus,
    source:                row['source'] == null ? null : (String(row['source']) as PlanSource),
    trigger:               row['trigger'] == null ? null : (String(row['trigger']) as PlanTrigger),
    snapshot:              row['snapshot'] == null ? null : String(row['snapshot']),
    raw_plan:              row['raw_plan'] == null ? null : String(row['raw_plan']),
    validated_plan:        row['validated_plan'] == null ? null : String(row['validated_plan']),
    rejections:            row['rejections'] == null ? null : String(row['rejections']),
    applied_master_ids:    safeJsonArray(row['applied_master_ids']).map(Number).filter(Number.isFinite),
    superseded_master_ids: safeJsonArray(row['superseded_master_ids']).map(Number).filter(Number.isFinite),
    model:                 row['model'] == null ? null : String(row['model']),
    input_tokens:          row['input_tokens'] == null ? null : Number(row['input_tokens']),
    output_tokens:         row['output_tokens'] == null ? null : Number(row['output_tokens']),
    error:                 row['error'] == null ? null : String(row['error']),
    created_at:            row['created_at'] == null ? null : Number(row['created_at']),
    staged_at:             row['staged_at'] == null ? null : Number(row['staged_at']),
    applied_at:            row['applied_at'] == null ? null : Number(row['applied_at']),
    // Present only on the list query, which derives them in SQL so the plan blob itself
    // never leaves the database. Undefined elsewhere, and the UI treats that as "unknown"
    // rather than as zero.
    ...digestOf(row),
  };
}

/**
 * The per-feature figures the list query pulls out of `validated_plan`.
 *
 * Booleans come back from JSON_EXTRACT as the literals `true`/`false`, which arrive over the
 * mysql2 wire as the strings "true"/"false" — not as JS booleans, and `Boolean("false")` is
 * true. Normalised here, once, rather than in each caller that would have got it wrong.
 */
function digestOf(row: RowDataPacket): Partial<AutopilotPlanRow> {
  if (!('assignment_count' in row)) return {};
  const num = (v: unknown): number | null => (v == null ? null : Number(v));
  const bool = (v: unknown): boolean | null => {
    if (v == null) return null;
    const t = String(v).toLowerCase();
    return t === 'true' || t === '1';
  };
  return {
    assignment_count:      num(row['assignment_count']),
    summary:               row['summary'] == null ? null : String(row['summary']),
    harvest_enabled:       bool(row['harvest_enabled']),
    harvest_min_clicks:    num(row['harvest_min_clicks']),
    harvest_acos_multiple: num(row['harvest_acos_multiple']),
    harvest_campaigns:     num(row['harvest_campaigns']),
    negation_enabled:      bool(row['negation_enabled']),
    negation_min_clicks:   num(row['negation_min_clicks']),
    negation_match_type:   row['negation_match_type'] == null ? null : String(row['negation_match_type']),
  };
}

export interface SettingsPatch extends Partial<GoalFields> {
  mode?:                AutopilotMode;
  target_acos?:         number | null;
  break_even_acos?:     number | null;
  bid_floor?:           number | null;
  bid_ceiling?:         number | null;
  aggressiveness?:      Aggressiveness;
  max_actions_per_run?: number;
  excluded_campaigns?:  string[];
  harvesting_enabled?:  boolean;
  negation_enabled?:    boolean;
  harvest_min_clicks?:          number | null;
  harvest_max_acos_multiple?:   number | null;
  negation_min_clicks_no_sale?: number | null;
  negation_match_type?:         string | null;
  dayparting_enabled?:  boolean;
  dayparting_min_mult?: number;
  dayparting_max_mult?: number;
  included_asins?:      string[];
  monthly_budget_cap?:  number | null;
  pause_at_cap?:        boolean;
}

export interface NewPlanRow {
  marketplace_id:        string;
  status:                PlanStatus;
  source?:               PlanSource | null;
  trigger?:              PlanTrigger | null;
  snapshot?:             string | null;
  raw_plan?:             string | null;
  validated_plan?:       string | null;
  rejections?:           string | null;
  model?:                string | null;
  input_tokens?:         number | null;
  output_tokens?:        number | null;
  error?:                string | null;
}

export interface PlanPatch {
  status?:                PlanStatus;
  validated_plan?:        string | null;
  rejections?:            string | null;
  applied_master_ids?:    number[];
  superseded_master_ids?: number[];
  error?:                 string | null;
  staged_at?:             number | null;
  applied_at?:            number | null;
}

export const autopilotRepository = {
  /**
   * Settings for one marketplace, or null when Autopilot was never configured.
   *
   * This read does NOT swallow its error. A missing `autopilot_settings` table means the
   * tenant never received the backfill, and returning null there would present a broken
   * tenant as a merely-unconfigured one — so the settings endpoint would answer "off"
   * forever and the real fault would never surface. Let it throw.
   */
  async getSettings(dbName: string, marketplaceId: string): Promise<AutopilotSettings | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM autopilot_settings WHERE marketplace_id = ? LIMIT 1`,
      [marketplaceId],
    );
    const row = (rows as RowDataPacket[])[0];
    return row ? toSettings(row) : null;
  },

  /** Every configured marketplace for this tenant. Used by the first-plan enqueue sweep. */
  async listSettings(dbName: string): Promise<AutopilotSettings[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM autopilot_settings ORDER BY id ASC`,
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    return (rows as RowDataPacket[]).map(toSettings);
  },

  /**
   * Like listSettings, but a read error throws instead of reading as "no settings": the
   * Manage Users flag must not be wiped (and its "since" date lost) by a passing DB error.
   * Only a tenant without the table (never set up) is empty.
   */
  async listSettingsStrict(dbName: string): Promise<AutopilotSettings[]> {
    try {
      const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(`SELECT * FROM autopilot_settings ORDER BY id ASC`);
      return (rows as RowDataPacket[]).map(toSettings);
    } catch (err) {
      if ((err as { code?: string }).code === 'ER_NO_SUCH_TABLE') return [];
      throw err;
    }
  },

  /**
   * Create-or-update, keyed on the unique marketplace_id index.
   *
   * Only the columns present in `patch` are written, so a partial save (say, flipping
   * mode) cannot blank out a seller's floor and ceiling — which an INSERT-with-defaults
   * ON DUPLICATE KEY UPDATE of every column silently would.
   */
  async upsertSettings(dbName: string, marketplaceId: string, patch: SettingsPatch): Promise<void> {
    const pool = getTenantPool(dbName);
    const ts = nowSec();

    const cols: Record<string, unknown> = {};
    if (patch.mode                !== undefined) cols['mode']                = patch.mode;
    if (patch.target_acos         !== undefined) cols['target_acos']         = patch.target_acos;
    if (patch.break_even_acos     !== undefined) cols['break_even_acos']     = patch.break_even_acos;
    if (patch.bid_floor           !== undefined) cols['bid_floor']           = patch.bid_floor;
    if (patch.bid_ceiling         !== undefined) cols['bid_ceiling']         = patch.bid_ceiling;
    if (patch.aggressiveness      !== undefined) cols['aggressiveness']      = patch.aggressiveness;
    if (patch.max_actions_per_run !== undefined) cols['max_actions_per_run'] = patch.max_actions_per_run;
    if (patch.excluded_campaigns  !== undefined) cols['excluded_campaigns']  = JSON.stringify(patch.excluded_campaigns);
    if (patch.harvesting_enabled  !== undefined) cols['harvesting_enabled']  = patch.harvesting_enabled ? 1 : 0;
    if (patch.negation_enabled    !== undefined) cols['negation_enabled']    = patch.negation_enabled ? 1 : 0;
    if (patch.harvest_min_clicks          !== undefined) cols['harvest_min_clicks']          = patch.harvest_min_clicks;
    if (patch.harvest_max_acos_multiple   !== undefined) cols['harvest_max_acos_multiple']   = patch.harvest_max_acos_multiple;
    if (patch.negation_min_clicks_no_sale !== undefined) cols['negation_min_clicks_no_sale'] = patch.negation_min_clicks_no_sale;
    if (patch.negation_match_type         !== undefined) cols['negation_match_type']         = patch.negation_match_type;
    if (patch.dayparting_enabled  !== undefined) cols['dayparting_enabled']  = patch.dayparting_enabled ? 1 : 0;
    if (patch.dayparting_min_mult !== undefined) cols['dayparting_min_mult'] = patch.dayparting_min_mult;
    if (patch.dayparting_max_mult !== undefined) cols['dayparting_max_mult'] = patch.dayparting_max_mult;
    if (patch.included_asins      !== undefined) cols['included_asins']      = JSON.stringify(patch.included_asins);
    if (patch.monthly_budget_cap  !== undefined) cols['monthly_budget_cap']  = patch.monthly_budget_cap;
    if (patch.pause_at_cap        !== undefined) cols['pause_at_cap']        = patch.pause_at_cap ? 1 : 0;
    if (patch.goal_type           !== undefined) cols['goal_type']           = patch.goal_type;
    if (patch.goal_value          !== undefined) cols['goal_value']          = patch.goal_value;
    if (patch.growth_max_acos     !== undefined) cols['growth_max_acos']     = patch.growth_max_acos;
    if (patch.client_notes        !== undefined) cols['client_notes']        = patch.client_notes;
    if (patch.upcoming_events     !== undefined) cols['upcoming_events']     = JSON.stringify(patch.upcoming_events);
    if (patch.do_not_advertise    !== undefined) cols['do_not_advertise']    = JSON.stringify(patch.do_not_advertise);
    if (patch.protected_campaigns !== undefined) cols['protected_campaigns'] = JSON.stringify(patch.protected_campaigns);
    if (patch.product_overrides   !== undefined) cols['product_overrides']   = JSON.stringify(patch.product_overrides);
    if (patch.lock_days           !== undefined) cols['lock_days']           = patch.lock_days;
    if (patch.growth_step_pct     !== undefined) cols['growth_step_pct']     = patch.growth_step_pct;
    if (patch.allow_budget_changes      !== undefined) cols['allow_budget_changes']      = patch.allow_budget_changes ? 1 : 0;
    if (patch.allow_placement_changes   !== undefined) cols['allow_placement_changes']   = patch.allow_placement_changes ? 1 : 0;
    if (patch.allow_new_campaigns       !== undefined) cols['allow_new_campaigns']       = patch.allow_new_campaigns ? 1 : 0;
    if (patch.max_budget_step_pct       !== undefined) cols['max_budget_step_pct']       = patch.max_budget_step_pct;
    if (patch.max_placement_step_pct    !== undefined) cols['max_placement_step_pct']    = patch.max_placement_step_pct;
    if (patch.new_campaign_daily_budget !== undefined) cols['new_campaign_daily_budget'] = patch.new_campaign_daily_budget;

    const names  = Object.keys(cols);
    const insertCols = ['marketplace_id', ...names, 'created_at', 'updated_at'];
    const insertVals = [marketplaceId, ...names.map((n) => cols[n]), ts, ts];
    const updates = [...names.map((n) => `${n} = VALUES(${n})`), 'updated_at = VALUES(updated_at)'];

    await pool.query(
      `INSERT INTO autopilot_settings (${insertCols.join(', ')})
       VALUES (${insertCols.map(() => '?').join(', ')})
       ON DUPLICATE KEY UPDATE ${updates.join(', ')}`,
      insertVals,
    );
  },

  /**
   * Autopilot's keyword-harvesting rule for a marketplace, if it has made one yet.
   *
   * Found by the name autopilot.service writes, which is the same thing the seller sees in
   * their rule list. Returns null before the first plan is staged — harvesting needs
   * campaigns to harvest FROM, and a brand-new account has none, so "configured but not
   * running yet" is a real and common state the UI has to be able to say out loud.
   */
  async getHarvestRule(dbName: string, marketplaceId: string): Promise<{ id: number; status: string } | null> {
    const pool = getTenantPool(dbName);
    // Matched against the legacy name too: a rule written before the "(by Bid Bison AI)"
    // suffix existed is still Autopilot's own, and treating it as absent would have the
    // service write a second one alongside it.
    const harvestNames = nameInClause(HARVEST_RULE_NAMES);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, rule_status FROM master_rule_data
        WHERE rule_type = 'search_term' AND marketplace_id = ?
          AND ${harvestNames.sql} AND deleted_at IS NULL
        LIMIT 1`,
      [marketplaceId, ...harvestNames.params],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    const row = (rows as RowDataPacket[])[0];
    return row ? { id: Number(row['id']), status: String(row['rule_status'] ?? '') } : null;
  },

  /**
   * What Autopilot is actually running for a marketplace, for the seller to read.
   *
   * The Autopilot page could show the bid settings and the plan history, and nothing at all
   * about keyword harvesting or stock rules — so a seller who switched all three on during
   * setup could see evidence of one of them. This is the other two, in the same terms: is
   * the rule there, is it live, and has it done anything.
   *
   * Counts come from adv_applied_rule_logs, which is where both the harvester and the rule
   * engine record what they applied, so "47 keywords added" is the real number rather than
   * a restatement of the setting.
   */
  async getAutomationSummary(dbName: string, marketplaceId: string): Promise<{
    /**
     * `applied` = every row Amazon took (kept for older clients); `harvested` = keywords /
     * product targets added, `blocked` = search terms negated. applied = harvested + blocked.
     */
    harvest: {
      id: number; status: string; applied: number; harvested: number; blocked: number;
      previewed: number; lastRun: number | null;
    } | null;
    // `pauseBelowDays` / `resumeAtDays` so the card can state the rule in the seller's own
    // numbers rather than just "set up" — the thresholds ARE the rule, and a card that will
    // not say them is asking the seller to go and look somewhere else to trust it.
    // `name` / `owned`: a rule the seller made on the Stock Rules page for every product counts
    // too (autopilotStockRule), named on the card; it used to show nothing.
    stock:   { id: number; status: string; pauseBelowDays: number | null; resumeAtDays: number | null; name: string; owned: boolean } | null;
    strategies: { active: number };
  }> {
    const pool = getTenantPool(dbName);

    const named = async (ruleType: string, names: readonly string[]) => {
      const n = nameInClause(names);
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT id, rule_status FROM master_rule_data
          WHERE rule_type = ? AND marketplace_id = ? AND ${n.sql} AND deleted_at IS NULL LIMIT 1`,
        [ruleType, marketplaceId, ...n.params],
      ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
      const r = (rows as RowDataPacket[])[0];
      return r ? { id: Number(r['id']), status: String(r['rule_status'] ?? '') } : null;
    };

    const harvestMaster = await named('search_term', HARVEST_RULE_NAMES);

    const picked = autopilotStockRule(await advertisingRepository.listStockRulesWithSubs(dbName, marketplaceId).catch((err: unknown) => {
      logger.warn(`autopilot-repo: stock rules unreadable db=${dbName}: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }));
    const stock = picked ? {
      id: picked.id, status: picked.rule_status, name: picked.name, owned: picked.owned,
      pauseBelowDays: picked.pause_below_days, resumeAtDays: picked.resume_at_days,
    } : null;

    let harvest = null as Awaited<ReturnType<typeof this.getAutomationSummary>>['harvest'];
    if (harvestMaster) {
      // Blocks and harvests share the log; the shared predicate tells them apart (the card
      // used to call 79 blocked terms "79 keywords added").
      const [logs] = await pool.query<RowDataPacket[]>(
        `SELECT status, ${negateLogSql()} AS negate, COUNT(*) n, MAX(${unixSecondsSql('created_at')}) last FROM adv_applied_rule_logs
          WHERE master_rule_id = ? GROUP BY status, negate`,
        [harvestMaster.id],
      ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
      let harvested = 0, blocked = 0, previewed = 0, lastRun: number | null = null;
      for (const r of logs as RowDataPacket[]) {
        const n = Number(r['n'] ?? 0);
        if (String(r['status']) === 'success') {
          if (Number(r['negate'] ?? 0) === 1) blocked += n; else harvested += n;
        }
        if (String(r['status']) === 'dry_run') previewed += n;
        const t = Number(r['last'] ?? 0);
        if (t && (!lastRun || t > lastRun)) lastRun = t;
      }
      harvest = { ...harvestMaster, applied: harvested + blocked, harvested, blocked, previewed, lastRun };
    }

    const [act] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) n FROM master_rule_data
        WHERE rule_mode = 'AI_STRATEGY' AND rule_status = 'ACTIVE'
          AND marketplace_id = ? AND deleted_at IS NULL`,
      [marketplaceId],
    ).catch(() => [[{ n: 0 }] as RowDataPacket[], null] as [RowDataPacket[], null]);

    return { harvest, stock, strategies: { active: Number((act as RowDataPacket[])[0]?.['n'] ?? 0) } };
  },

  /** Autopilot's own latch. Never shared with the first-analysis email's. */
  async touchLastPlanned(dbName: string, marketplaceId: string, ts: number): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE autopilot_settings SET last_planned_at = ?, updated_at = ? WHERE marketplace_id = ?`,
      [ts, nowSec(), marketplaceId],
    );
  },

  /** Kill switch. Independent of `mode`, so the seller's configuration survives a pause. */
  async pauseAutopilot(dbName: string, marketplaceId: string, reason: string): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE autopilot_settings SET paused_at = ?, paused_reason = ?, updated_at = ? WHERE marketplace_id = ?`,
      [nowSec(), reason.slice(0, 255), nowSec(), marketplaceId],
    );
  },

  async resumeAutopilot(dbName: string, marketplaceId: string): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `UPDATE autopilot_settings SET paused_at = NULL, paused_reason = NULL, updated_at = ? WHERE marketplace_id = ?`,
      [nowSec(), marketplaceId],
    );
  },

  /**
   * Stores the spend safety check's state (null state clears it). Throws: the caller decides
   * whether a failed write may be ignored.
   */
  async setSafety(dbName: string, marketplaceId: string, mark: SafetyMark, detail?: SafetyDetail | null): Promise<void> {
    await getTenantPool(dbName).query(
      `UPDATE autopilot_settings
          SET safety_state = ?, safety_since = ?, safety_clear_since = ?,
              safety_detail = ${detail === undefined ? 'safety_detail' : '?'}, updated_at = ?
        WHERE marketplace_id = ?`,
      [
        mark.state, mark.state ? mark.since : null, mark.state ? mark.clearSince : null,
        ...(detail === undefined ? [] : [mark.state && detail ? JSON.stringify(detail) : null]),
        nowSec(), marketplaceId,
      ],
    );
  },

  /** The month (YYYY-MM) AI raises stop for the monthly budget, or null. Throws. */
  async setBudgetRaisesMonth(dbName: string, marketplaceId: string, month: string | null): Promise<void> {
    await getTenantPool(dbName).query(
      `UPDATE autopilot_settings SET budget_raises_month = ?, updated_at = ? WHERE marketplace_id = ?`,
      [month, nowSec(), marketplaceId],
    );
  },

  /**
   * Whether AI bid raises are stopped for this marketplace (spend safety check, or the monthly
   * budget at 90%+). Read by the rule engine with its own pool. Fails open: false on any error
   * (a tenant not migrated yet, a passing DB error), so a read problem never freezes bids.
   */
  async raisesStopped(pool: Pool, marketplaceId: string, now = nowSec()): Promise<boolean> {
    try {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT mode, safety_state, budget_raises_month FROM autopilot_settings WHERE marketplace_id = ? LIMIT 1`,
        [marketplaceId],
      );
      const r = (rows as RowDataPacket[])[0];
      return raisesStoppedFrom(r ? { mode: r['mode'], safety_state: r['safety_state'], budget_raises_month: r['budget_raises_month'] } : null, now);
    } catch (err) {
      logger.debug(`autopilot-repo: raises-stopped flag not read for ${marketplaceId}: ${(err as Error).message}`);
      return false;
    }
  },

  async insertPlan(dbName: string, row: NewPlanRow): Promise<number> {
    const pool = getTenantPool(dbName);
    const [result] = await pool.query<ResultSetHeader>(
      `INSERT INTO autopilot_plans
         (marketplace_id, status, source, \`trigger\`, snapshot, raw_plan, validated_plan,
          rejections, model, input_tokens, output_tokens, error, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.marketplace_id, row.status, row.source ?? null, row.trigger ?? null,
        row.snapshot ?? null, row.raw_plan ?? null, row.validated_plan ?? null,
        row.rejections ?? null, row.model ?? null, row.input_tokens ?? null,
        row.output_tokens ?? null, row.error ?? null, nowSec(),
      ],
    );
    return result.insertId;
  },

  async updatePlan(dbName: string, id: number, patch: PlanPatch): Promise<void> {
    const sets: string[] = [];
    const params: unknown[] = [];

    if (patch.status                !== undefined) { sets.push('status = ?');                params.push(patch.status); }
    if (patch.validated_plan        !== undefined) { sets.push('validated_plan = ?');        params.push(patch.validated_plan); }
    if (patch.rejections            !== undefined) { sets.push('rejections = ?');            params.push(patch.rejections); }
    if (patch.applied_master_ids    !== undefined) { sets.push('applied_master_ids = ?');    params.push(JSON.stringify(patch.applied_master_ids)); }
    if (patch.superseded_master_ids !== undefined) { sets.push('superseded_master_ids = ?'); params.push(JSON.stringify(patch.superseded_master_ids)); }
    if (patch.error                 !== undefined) { sets.push('error = ?');                 params.push(patch.error); }
    if (patch.staged_at             !== undefined) { sets.push('staged_at = ?');             params.push(patch.staged_at); }
    if (patch.applied_at            !== undefined) { sets.push('applied_at = ?');            params.push(patch.applied_at); }

    if (!sets.length) return;

    const pool = getTenantPool(dbName);
    await pool.query(`UPDATE autopilot_plans SET ${sets.join(', ')} WHERE id = ?`, [...params, id]);
  },

  /** The dry-run rows of several strategies in one query (uses the marketplace + master + time index). */
  async listDryRunRows(dbName: string, marketplaceId: string, masterIds: number[], limit: number): Promise<RowDataPacket[]> {
    if (!masterIds.length) return [];
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, master_rule_id, campaign_id, campaign_name, keyword_text, target_text, match_type, old_bid, new_bid, display_change_text
         FROM adv_applied_rule_logs
        WHERE marketplace_id = ? AND master_rule_id IN (?) AND status = 'dry_run'
        ORDER BY created_at DESC, id DESC LIMIT ?`,
      [marketplaceId, masterIds, limit],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    return rows as RowDataPacket[];
  },

  async getPlanById(dbName: string, id: number): Promise<AutopilotPlanRow | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT * FROM autopilot_plans WHERE id = ? LIMIT 1`, [id],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    const row = (rows as RowDataPacket[])[0];
    return row ? toPlan(row) : null;
  },

  /**
   * Paged plan history.
   *
   * `snapshot`, `raw_plan` and `validated_plan` are mediumtext and stay out of the list on
   * purpose — a 50-row page carrying three blobs each is megabytes over the wire for a
   * screen that shows a status and a few counts.
   *
   * What the screen DOES need out of `validated_plan` is pulled server-side as scalars:
   * how many campaigns a plan assigns, and what it set harvesting and negation to. Those are
   * what let the Plans view split by feature — "this plan moved 84 campaigns and promoted
   * search terms at 10 clicks" — without sending the plan itself.
   *
   * Every JSON read is wrapped in a JSON_VALID guard with a valid-JSON fallback rather than
   * relying on the column being well formed. It holds a model's reply: a truncated write, or
   * one from before the schema settled, makes JSON_LENGTH raise and takes the whole page down
   * with it — turning one bad row into an empty screen.
   */
  async listPlans(
    dbName: string,
    q: { marketplace_id?: string; status?: PlanStatus },
    limit: number,
    offset: number,
  ): Promise<{ rows: AutopilotPlanRow[]; total: number }> {
    const pool = getTenantPool(dbName);
    const conds: string[] = [];
    const params: unknown[] = [];

    if (q.marketplace_id) { conds.push('marketplace_id = ?'); params.push(q.marketplace_id); }
    if (q.status)         { conds.push('status = ?');         params.push(q.status); }
    const where = conds.length ? `WHERE ${conds.join(' AND ')}` : '';

    const [countRows] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM autopilot_plans ${where}`, params,
    ).catch(() => [[{ total: 0 }] as unknown as RowDataPacket[], null] as [RowDataPacket[], null]);

    // A plan that failed before it validated has no validated_plan at all; the fallback
    // makes those read as an empty plan rather than as an error.
    const plan = `CASE WHEN JSON_VALID(validated_plan) THEN validated_plan ELSE '{}' END`;

    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, marketplace_id, status, source, \`trigger\`, rejections,
              applied_master_ids, superseded_master_ids, model, input_tokens, output_tokens,
              error, created_at, staged_at, applied_at,
              JSON_LENGTH(${plan}, '$.assignments')                        AS assignment_count,
              JSON_UNQUOTE(JSON_EXTRACT(${plan}, '$.summary'))             AS summary,
              JSON_EXTRACT(${plan}, '$.harvesting.enabled')                AS harvest_enabled,
              JSON_EXTRACT(${plan}, '$.harvesting.minClicks')              AS harvest_min_clicks,
              JSON_EXTRACT(${plan}, '$.harvesting.maxAcosMultiple')        AS harvest_acos_multiple,
              JSON_LENGTH(${plan}, '$.harvesting.campaignIds')             AS harvest_campaigns,
              JSON_EXTRACT(${plan}, '$.negation.enabled')                  AS negation_enabled,
              JSON_EXTRACT(${plan}, '$.negation.minClicksNoSale')          AS negation_min_clicks,
              JSON_UNQUOTE(JSON_EXTRACT(${plan}, '$.negation.matchType'))  AS negation_match_type
       FROM autopilot_plans ${where}
       ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, limit, offset],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);

    return {
      rows: (rows as RowDataPacket[]).map(toPlan),
      total: Number((countRows as RowDataPacket[])[0]?.['total'] ?? 0),
    };
  },

  /**
   * Marks still-open plans as superseded when a newer one arrives.
   *
   * Only `pending` and `staged` are touched. An `applied` plan is a historical fact and
   * must keep its status — the masters it created are what the next plan supersedes, and
   * that is tracked per-master, not per-plan.
   */
  /**
   * Every master rule id Autopilot has ever created for this marketplace.
   *
   * This is Autopilot's ownership record, and it exists because `rule_mode` cannot serve as
   * one: the manual "AI Strategies" page writes the SAME `rule_mode = 'AI_STRATEGY'` marker
   * that Autopilot does, since both go through rulePresetService. Filtering on rule_mode
   * alone, Autopilot would treat a strategy the seller applied by hand as its own — and its
   * pause switch would then deactivate the seller's explicit choices along with its own.
   *
   * Reads across ALL plan rows, not just live ones: a master created by a plan that was
   * later superseded is still an Autopilot master, and still Autopilot's to clean up.
   */
  async listOwnMasterIds(dbName: string, marketplaceId?: string): Promise<Set<number>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT applied_master_ids FROM autopilot_plans
        ${marketplaceId ? 'WHERE marketplace_id = ?' : ''}`,
      marketplaceId ? [marketplaceId] : [],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);

    const owned = new Set<number>();
    for (const r of rows as RowDataPacket[]) {
      for (const id of safeJsonArray(r['applied_master_ids'])) {
        const n = Number(id);
        if (Number.isFinite(n)) owned.add(n);
      }
    }
    // The waste guard's strategies (Ask me first, before approval) are Autopilot's too: pause and
    // switching off stop them, the weekly summary counts their changes, activating a plan replaces them.
    for (const id of await this.wasteGuardIds(dbName, marketplaceId)) owned.add(id);
    return owned;
  },

  /** Ids of Autopilot's harvesting rule of a marketplace (one, or none). */
  async harvestRuleIds(dbName: string, marketplaceId: string): Promise<number[]> {
    const names = nameInClause(HARVEST_RULE_NAMES);
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT id FROM master_rule_data
        WHERE rule_type = 'search_term' AND marketplace_id = ? AND ${names.sql} AND deleted_at IS NULL`,
      [marketplaceId, ...names.params],
    );
    return (rows as RowDataPacket[]).map((r) => Number(r['id'])).filter((n) => n > 0);
  },

  /** Master ids of the waste guard (settings.waste_guard_ids). Empty when unset or unreadable (column not added yet). */
  async wasteGuardIds(dbName: string, marketplaceId?: string): Promise<number[]> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT waste_guard_ids FROM autopilot_settings ${marketplaceId ? 'WHERE marketplace_id = ?' : ''}`,
      marketplaceId ? [marketplaceId] : [],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    const out: number[] = [];
    for (const r of rows as RowDataPacket[]) {
      for (const id of safeJsonArray(r['waste_guard_ids'])) {
        const n = Number(id);
        if (Number.isFinite(n) && n > 0) out.push(n);
      }
    }
    return out;
  },

  /** Campaigns the switched-on waste guard strategies run on (0 when none). */
  async wasteGuardCampaigns(dbName: string, marketplaceId: string): Promise<number> {
    const ids = await this.wasteGuardIds(dbName, marketplaceId);
    if (!ids.length) return 0;
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT campaign_list FROM master_rule_data
        WHERE id IN (${ids.map(() => '?').join(',')}) AND rule_status = 'ACTIVE' AND deleted_at IS NULL`,
      ids,
    );
    const campaigns = new Set<string>();
    for (const r of rows as RowDataPacket[]) {
      let list: unknown = r['campaign_list'];
      if (typeof list === 'string') { try { list = JSON.parse(list); } catch { list = null; } }
      if (list && typeof list === 'object') for (const id of Object.keys(list)) campaigns.add(id);
    }
    return campaigns.size;
  },

  async setWasteGuardIds(dbName: string, marketplaceId: string, ids: number[]): Promise<void> {
    await getTenantPool(dbName).query(
      `UPDATE autopilot_settings SET waste_guard_ids = ? WHERE marketplace_id = ?`,
      [ids.length ? JSON.stringify(ids) : null, marketplaceId],
    );
  },

  /**
   * Every AI strategy master of the marketplace (Autopilot's and the seller's own AI Strategies
   * page): the ones an AI check covers, so their bid changes are "the AI's" and every other rule's
   * are Rule Book changes. Fails open to an empty list (then only Autopilot's own rows count).
   */
  async listAiMasterIds(dbName: string, marketplaceId: string): Promise<number[]> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT id FROM master_rule_data WHERE marketplace_id = ? AND rule_mode = 'AI_STRATEGY'`, [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    return (rows as RowDataPacket[]).map((r) => Number(r['id'])).filter((n) => Number.isFinite(n));
  },

  /**
   * Autopilot strategies that a later plan replaced: every master any plan created, minus
   * the ones in each marketplace's latest applied plan. Every plan switches the previous
   * plan's strategies off and starts its own, so without this the AI Strategies list fills
   * up with switched-off copies and reads as "my strategies keep turning off" (That Mouse).
   */
  async replacedMasterIds(dbName: string): Promise<Set<number>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT marketplace_id, status, applied_master_ids, applied_at, id FROM autopilot_plans`,
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);

    const latest = new Map<string, RowDataPacket>();
    for (const r of rows as RowDataPacket[]) {
      if (String(r['status']) !== 'applied') continue;
      const m = String(r['marketplace_id']);
      const cur = latest.get(m);
      const key = (x: RowDataPacket): [number, number] => [Number(x['applied_at'] ?? 0), Number(x['id'])];
      if (!cur || key(r)[0] > key(cur)[0] || (key(r)[0] === key(cur)[0] && key(r)[1] > key(cur)[1])) latest.set(m, r);
    }
    const current = new Set<number>();
    for (const r of latest.values()) for (const id of safeJsonArray(r['applied_master_ids'])) current.add(Number(id));

    const replaced = new Set<number>();
    for (const r of rows as RowDataPacket[]) {
      for (const id of safeJsonArray(r['applied_master_ids'])) {
        const n = Number(id);
        if (Number.isFinite(n) && !current.has(n)) replaced.add(n);
      }
    }
    return replaced;
  },

  // ─── autopilot_events: the diary the timeline reads ───────────────────────

  /** Best-effort: a missing diary line must never fail the action it describes. */
  async addEvent(
    dbName: string,
    e: { marketplace_id: string; kind: string; message: string; detail?: unknown; plan_id?: number | null; created_at?: number },
  ): Promise<void> {
    const pool = getTenantPool(dbName);
    await pool.query(
      `INSERT INTO autopilot_events (marketplace_id, kind, message, detail, plan_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [
        e.marketplace_id, e.kind, e.message.slice(0, 500),
        e.detail === undefined ? null : JSON.stringify(e.detail),
        e.plan_id ?? null, e.created_at ?? nowSec(),
      ],
    ).catch((err: Error) => logger.warn(`autopilot-repo: event not recorded (${e.kind}) for ${dbName} - ${err.message}`));
  },

  async listEvents(
    dbName: string, marketplaceId: string, limit = 50, before: number | null = null,
  ): Promise<Array<{ id: number; kind: string; message: string; detail: unknown; plan_id: number | null; created_at: number }>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, kind, message, detail, plan_id, created_at FROM autopilot_events
        WHERE marketplace_id = ? ${before ? 'AND id < ?' : ''}
        ORDER BY created_at DESC, id DESC LIMIT ?`,
      before ? [marketplaceId, before, limit] : [marketplaceId, limit],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    return (rows as RowDataPacket[]).map((r) => {
      let detail: unknown = null;
      try { detail = r['detail'] ? JSON.parse(String(r['detail'])) : null; } catch { detail = null; }
      return {
        id: Number(r['id']), kind: String(r['kind']), message: String(r['message'] ?? ''),
        detail, plan_id: r['plan_id'] == null ? null : Number(r['plan_id']), created_at: Number(r['created_at']),
      };
    });
  },

  async lastEventOfKind(dbName: string, marketplaceId: string, kinds: string[]): Promise<{ kind: string; created_at: number; detail: unknown } | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT kind, created_at, detail FROM autopilot_events
        WHERE marketplace_id = ? AND kind IN (${kinds.map(() => '?').join(',')})
        ORDER BY created_at DESC, id DESC LIMIT 1`,
      [marketplaceId, ...kinds],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    const r = (rows as RowDataPacket[])[0];
    if (!r) return null;
    let detail: unknown = null;
    try { detail = r['detail'] ? JSON.parse(String(r['detail'])) : null; } catch { detail = null; }
    return { kind: String(r['kind']), created_at: Number(r['created_at']), detail };
  },

  /**
   * When the seller's current run of unapproved plans began: the first plan_ready line after
   * the last applied one (Ask me first). Null when no plan has been made since an approval, or
   * the diary cannot be read.
   */
  async waitingStreakSince(dbName: string, marketplaceId: string): Promise<number | null> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT MIN(created_at) AS since FROM autopilot_events
        WHERE marketplace_id = ? AND kind = 'plan_ready'
          AND created_at > COALESCE((SELECT MAX(created_at) FROM autopilot_events
                                      WHERE marketplace_id = ? AND kind = 'applied'), 0)`,
      [marketplaceId, marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    const since = (rows as RowDataPacket[])[0]?.['since'];
    return since == null ? null : Number(since);
  },

  /** The newest plan for a marketplace, for the status banner. */
  async latestPlan(dbName: string, marketplaceId: string): Promise<AutopilotPlanRow | null> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, marketplace_id, status, source, \`trigger\`, NULL AS snapshot, NULL AS raw_plan, NULL AS validated_plan,
              rejections, applied_master_ids, superseded_master_ids, model, input_tokens, output_tokens, error,
              created_at, staged_at, applied_at
         FROM autopilot_plans WHERE marketplace_id = ? ORDER BY id DESC LIMIT 1`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    const r = (rows as RowDataPacket[])[0];
    return r ? toPlan(r) : null;
  },

  // ─── autopilot_budget_state: the pacer's memory ──────────────────────────

  async listBudgetState(dbName: string, marketplaceId: string): Promise<Array<{
    campaign_id: string; ad_type: string | null; original_budget: number | null; last_budget: number | null;
    paused_by_pacer: boolean; paused_month: string | null;
  }>> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_id, ad_type, original_budget, last_budget, paused_by_pacer, paused_month
         FROM autopilot_budget_state WHERE marketplace_id = ?`,
      [marketplaceId],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    return (rows as RowDataPacket[]).map((r) => ({
      campaign_id: String(r['campaign_id']),
      ad_type: r['ad_type'] == null ? null : String(r['ad_type']),
      original_budget: r['original_budget'] == null ? null : Number(r['original_budget']),
      last_budget: r['last_budget'] == null ? null : Number(r['last_budget']),
      paused_by_pacer: Number(r['paused_by_pacer'] ?? 0) === 1,
      paused_month: r['paused_month'] == null ? null : String(r['paused_month']),
    }));
  },

  /**
   * Records what the pacer did to one campaign. `original_budget` is write-once: the first
   * value seen is the one handed back, never a value the pacer itself set.
   */
  /**
   * Keeps the local copy of campaign budgets (all_campaign_list.budget_amount) in step with what
   * Amazon accepted from the budget pacer, as undo does. Without it the copy waits for the next
   * campaign sync, and a pacer run that compares against it could leave a budget (an afternoon
   * top-up) standing for a whole day. Best-effort.
   */
  async storeCampaignBudgets(dbName: string, marketplaceId: string, rows: Array<{ campaign_id: string; budget: number }>): Promise<void> {
    const pool = getTenantPool(dbName);
    for (const r of rows) {
      await pool.query('UPDATE all_campaign_list SET budget_amount = ? WHERE campaign_id = ? AND marketplace_id = ?',
        [r.budget, r.campaign_id, marketplaceId]).catch(() => undefined);
    }
  },

  async saveBudgetState(
    dbName: string,
    marketplaceId: string,
    rows: Array<{ campaign_id: string; ad_type: string | null; original_budget: number | null; last_budget: number | null; paused_by_pacer?: boolean; paused_month?: string | null }>,
  ): Promise<void> {
    if (!rows.length) return;
    const pool = getTenantPool(dbName);
    const ts = nowSec();
    const values = rows.map(() => '(?, ?, ?, ?, ?, ?, ?, ?)').join(', ');
    const params: unknown[] = [];
    for (const r of rows) {
      params.push(
        marketplaceId, r.campaign_id, r.ad_type, r.original_budget, r.last_budget,
        r.paused_by_pacer ? 1 : 0, r.paused_month ?? null, ts,
      );
    }
    await pool.query(
      `INSERT INTO autopilot_budget_state
         (marketplace_id, campaign_id, ad_type, original_budget, last_budget, paused_by_pacer, paused_month, updated_at)
       VALUES ${values}
       ON DUPLICATE KEY UPDATE
         original_budget = COALESCE(original_budget, VALUES(original_budget)),
         last_budget = VALUES(last_budget),
         paused_by_pacer = VALUES(paused_by_pacer),
         paused_month = VALUES(paused_month),
         updated_at = VALUES(updated_at)`,
      params,
    );
  },

  async clearBudgetState(dbName: string, marketplaceId: string, campaignIds: string[]): Promise<void> {
    if (!campaignIds.length) return;
    const pool = getTenantPool(dbName);
    await pool.query(
      `DELETE FROM autopilot_budget_state WHERE marketplace_id = ? AND campaign_id IN (${campaignIds.map(() => '?').join(',')})`,
      [marketplaceId, ...campaignIds],
    );
  },

  /**
   * Campaigns that advertise any of these ASINs, from the two places that know: the synced
   * product ads and the Sponsored Products advertised-product report (which also covers ads
   * the product-ad sync has not reached yet).
   */
  /** The ASINs each campaign advertises (synced product ads + advertised-product report). Never throws. */
  async asinsByCampaign(dbName: string, marketplaceId: string, campaignIds: string[]): Promise<Map<string, string[]>> {
    const out = new Map<string, string[]>();
    for (const r of await productAdRows(getTenantPool(dbName), marketplaceId, 'campaign_id', campaignIds)) {
      const list = out.get(r.campaign_id) ?? [];
      if (!list.includes(r.asin)) list.push(r.asin);
      out.set(r.campaign_id, list);
    }
    return out;
  },

  /**
   * Prompt v2: campaigns a person or another tool changed since `sinceSec` (History sources
   * you / bmate / outside, not undone): their campaign must be left alone for the lock days.
   */
  async campaignsChangedOutside(dbName: string, marketplaceId: string, sinceSec: number): Promise<Set<string>> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT DISTINCT campaign_id FROM change_events
        WHERE marketplace_id = ? AND source IN ('you', 'bmate', 'outside') AND status <> 'undone'
          AND created_at >= ? AND campaign_id IS NOT NULL AND campaign_id <> ''`,
      [marketplaceId, sinceSec]);
    return new Set((rows as RowDataPacket[]).map((r) => String(r['campaign_id'])));
  },

  /**
   * Prompt v2 memory: per campaign, the newest AI check (since `sinceSec`) that raised or
   * lowered bids there, and the verdicts recorded since for the keywords the AI changed.
   */
  async lastAiChanges(dbName: string, marketplaceId: string, sinceSec: number): Promise<Map<string, { at: number; raised: number; lowered: number; worked: number; flat: number; worse: number }>> {
    const pool = getTenantPool(dbName);
    const [[changes], [verdicts]] = await Promise.all([
      pool.query<RowDataPacket[]>(
        `SELECT d.campaign_id, MAX(r.created_at) AS at, SUM(d.action = 'raise') AS raised, SUM(d.action = 'lower') AS lowered
           FROM bid_decisions d JOIN ai_check_runs r ON r.id = d.check_id
          WHERE d.marketplace_id = ? AND d.action IN ('raise', 'lower') AND r.created_at >= ? AND d.campaign_id IS NOT NULL
          GROUP BY d.campaign_id`, [marketplaceId, sinceSec]),
      pool.query<RowDataPacket[]>(
        `SELECT k.campaign_id, o.verdict, COUNT(*) AS n
           FROM bid_outcomes o
           JOIN (SELECT DISTINCT entity_id, campaign_id FROM bid_decisions
                  WHERE marketplace_id = ? AND action IN ('raise', 'lower') AND campaign_id IS NOT NULL) k ON k.entity_id = o.entity_id
          WHERE o.marketplace_id = ? AND o.created_at >= ?
          GROUP BY k.campaign_id, o.verdict`, [marketplaceId, marketplaceId, sinceSec]),
    ]);
    const out = new Map<string, { at: number; raised: number; lowered: number; worked: number; flat: number; worse: number }>();
    for (const r of changes as RowDataPacket[]) {
      out.set(String(r['campaign_id']), { at: Number(r['at'] ?? 0), raised: Number(r['raised'] ?? 0), lowered: Number(r['lowered'] ?? 0), worked: 0, flat: 0, worse: 0 });
    }
    for (const r of verdicts as RowDataPacket[]) {
      const e = out.get(String(r['campaign_id']));
      const v = String(r['verdict']);
      if (e && (v === 'worked' || v === 'flat' || v === 'worse')) e[v] += Number(r['n'] ?? 0);
    }
    return out;
  },

  /** Sponsored Products daily spend and budget per campaign over [start, end], for "ran out of budget" days. */
  async spBudgetDays(dbName: string, marketplaceId: string, start: string, end: string): Promise<Map<string, Array<{ cost: number; budget: number | null }>>> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT campaign_id, report_date, SUM(cost) AS cost, MAX(campaign_budget_amount) AS budget FROM sp_campaigns_report
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? GROUP BY campaign_id, report_date`,
      [marketplaceId, start, end]);
    const out = new Map<string, Array<{ cost: number; budget: number | null }>>();
    for (const r of rows as RowDataPacket[]) {
      const id = String(r['campaign_id']);
      out.set(id, [...(out.get(id) ?? []), { cost: Number(r['cost']) || 0, budget: r['budget'] == null ? null : Number(r['budget']) }]);
    }
    return out;
  },

  /**
   * Prompt v2 growth list: search terms (and ASINs) that sold in these automatic campaigns over
   * [start, end], per source campaign: clicks, 7-day orders, sales and spend. `minOrders` and up.
   */
  async autoSearchTermWinners(
    dbName: string, marketplaceId: string, campaignIds: string[], start: string, end: string, minOrders: number,
  ): Promise<Array<{ term: string; campaign_id: string; clicks: number; orders: number; sales: number; spend: number }>> {
    if (!campaignIds.length) return [];
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT LOWER(TRIM(search_term)) AS term, campaign_id, SUM(clicks) AS clicks, SUM(purchases7d) AS orders, SUM(sales7d) AS sales, SUM(cost) AS spend
         FROM sp_search_term_report
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND campaign_id IN (?) AND search_term IS NOT NULL AND search_term <> ''
        GROUP BY LOWER(TRIM(search_term)), campaign_id
       HAVING orders >= ?
        ORDER BY orders DESC LIMIT 500`,
      [marketplaceId, start, end, campaignIds, minOrders]);
    return (rows as RowDataPacket[]).map((r) => ({
      term: String(r['term']), campaign_id: String(r['campaign_id']), clicks: Number(r['clicks'] ?? 0),
      orders: Number(r['orders'] ?? 0), sales: Number(r['sales'] ?? 0), spend: Number(r['spend'] ?? 0),
    }));
  },

  /** Every keyword text the account already runs (lower case), from the keyword mirror. */
  async keywordTexts(dbName: string, marketplaceId: string): Promise<Set<string>> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT DISTINCT LOWER(TRIM(keyword_text)) AS k FROM advertising_keyword_targeting
        WHERE marketplace_id = ? AND keyword_text IS NOT NULL AND UPPER(COALESCE(state, '')) <> 'ARCHIVED'`, [marketplaceId]);
    return new Set((rows as RowDataPacket[]).map((r) => String(r['k'])));
  },

  /** Sponsored Products spend per advertised ASIN over [start, end]. */
  async spSpendByAsin(dbName: string, marketplaceId: string, start: string, end: string): Promise<Map<string, number>> {
    const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
      `SELECT UPPER(advertised_asin) AS asin, SUM(cost) AS spend FROM sp_advertised_product_report
        WHERE marketplace_id = ? AND report_date BETWEEN ? AND ? AND advertised_asin IS NOT NULL AND advertised_asin <> ''
        GROUP BY UPPER(advertised_asin)`, [marketplaceId, start, end]);
    return new Map((rows as RowDataPacket[]).map((r) => [String(r['asin']), Number(r['spend'] ?? 0)]));
  },

  /** Sponsored Products ad sales per campaign and advertised ASIN over [start, end] (7-day sales). */
  async spSalesByCampaignAsin(
    dbName: string, marketplaceId: string, campaignIds: string[], start: string, end: string,
  ): Promise<Map<string, Array<{ asin: string; sales: number }>>> {
    const out = new Map<string, Array<{ asin: string; sales: number }>>();
    // The dates go into the SQL text (readIn binds only the marketplace and the ids): days only.
    const day = /^\d{4}-\d{2}-\d{2}$/;
    if (!campaignIds.length || !day.test(start) || !day.test(end)) return out;
    const rows = await readIn(getTenantPool(dbName),
      `SELECT campaign_id, UPPER(advertised_asin) AS asin, COALESCE(SUM(sales7d), 0) AS sales
         FROM sp_advertised_product_report
        WHERE marketplace_id = ? AND campaign_id IN (%IN%) AND NULLIF(advertised_asin, '') IS NOT NULL
          AND report_date BETWEEN '${start}' AND '${end}'
        GROUP BY campaign_id, UPPER(advertised_asin)`, marketplaceId, campaignIds);
    for (const r of rows) {
      const id = String(r['campaign_id']);
      out.set(id, [...(out.get(id) ?? []), { asin: String(r['asin']), sales: Number(r['sales']) || 0 }]);
    }
    return out;
  },

  async campaignsAdvertising(dbName: string, marketplaceId: string, asins: string[]): Promise<string[]> {
    const rows = await productAdRows(getTenantPool(dbName), marketplaceId, 'asin', asins);
    return [...new Set(rows.map((r) => r.campaign_id))];
  },

  /**
   * Everything the harvest needs to place winning terms from these AUTOMATIC campaigns: the
   * products each source ad group advertises, and every ad group of an ENABLED MANUAL
   * Sponsored Products campaign that advertises one of them (enabled ad group, what it
   * targets, its 30-day ad sales). The same product-ad sources as campaignsAdvertising,
   * read the other way round. Takes the worker's pool. Reads degrade to "nothing known",
   * which places nothing (the term is counted as having no destination).
   */
  async loadHarvestDestinations(pool: Pool, marketplaceId: string, sourceCampaignIds: string[]): Promise<HarvestDestinationIndex> {
    const index = emptyHarvestDestinationIndex();
    const sources = new Set(sourceCampaignIds.map(String));
    if (!sources.size) return index;

    const add = (key: string, asin: string): void => {
      const set = index.sourceAsins.get(key) ?? new Set<string>();
      set.add(asin);
      index.sourceAsins.set(key, set);
    };
    for (const r of await productAdRows(pool, marketplaceId, 'campaign_id', [...sources])) {
      add(`${r.campaign_id}|${r.ad_group_id}`, r.asin);
      add(`${r.campaign_id}|*`, r.asin);
    }
    const asins = [...new Set([...index.sourceAsins.values()].flatMap((s) => [...s]))];
    if (!asins.length) return index;

    // Ad groups elsewhere that advertise one of those products.
    const groups = new Map<string, { campaignId: string; asins: Set<string> }>();
    for (const r of await productAdRows(pool, marketplaceId, 'asin', asins)) {
      if (sources.has(r.campaign_id) || !r.ad_group_id) continue;
      const g = groups.get(r.ad_group_id) ?? { campaignId: r.campaign_id, asins: new Set<string>() };
      g.asins.add(r.asin);
      groups.set(r.ad_group_id, g);
    }
    if (!groups.size) return index;

    const campaignIds = [...new Set([...groups.values()].map((g) => g.campaignId))];
    const adGroupIds = [...groups.keys()];
    const [campaigns, adGroups, kwHolds, tgHolds, sales] = await Promise.all([
      readIn(pool,
        `SELECT campaign_id, MAX(campaign_name) AS name, MAX(UPPER(state)) AS state,
                MAX(UPPER(targeting_settings)) AS targeting, DATE_FORMAT(MAX(start_date), '%Y-%m-%d') AS start
           FROM all_campaign_list
          WHERE marketplace_id = ? AND ad_type = 'SPONSORED_PRODUCTS' AND campaign_id IN (%IN%)
          GROUP BY campaign_id`, marketplaceId, campaignIds),
      readIn(pool,
        `SELECT ad_group_id, MAX(ad_group_name) AS name, MAX(UPPER(ad_group_state)) AS state
           FROM advertising_campaign_ad_groups
          WHERE marketplace_id = ? AND ad_group_id IN (%IN%)
          GROUP BY ad_group_id`, marketplaceId, adGroupIds),
      // Keywords: the report-derived list and the full mirror bid-sync keeps.
      readIn(pool,
        `SELECT DISTINCT ad_group_id FROM all_targeting_list
          WHERE marketplace_id = ? AND ad_group_id IN (%IN%)
            AND match_type IN ('EXACT', 'PHRASE', 'BROAD')
            AND COALESCE(UPPER(ad_keyword_status), '') <> 'ARCHIVED'
         UNION
         SELECT DISTINCT ad_group_id FROM advertising_keyword_targeting
          WHERE marketplace_id = ? AND ad_group_id IN (%IN%)
            AND match_type IN ('EXACT', 'PHRASE', 'BROAD')
            AND COALESCE(UPPER(state), '') <> 'ARCHIVED'`, marketplaceId, adGroupIds, 2),
      // Product targets, the same two sources.
      readIn(pool,
        `SELECT DISTINCT ad_group_id FROM all_targeting_list
          WHERE marketplace_id = ? AND ad_group_id IN (%IN%)
            AND match_type = 'TARGETING_EXPRESSION'
            AND COALESCE(UPPER(ad_keyword_status), '') <> 'ARCHIVED'
         UNION
         SELECT DISTINCT ad_group_id FROM advertising_product_targeting
          WHERE marketplace_id = ? AND ad_group_id IN (%IN%)
            AND COALESCE(UPPER(product_targeting_state), '') <> 'ARCHIVED'`, marketplaceId, adGroupIds, 2),
      readIn(pool,
        `SELECT ad_group_id, COALESCE(SUM(sales14d), 0) AS sales FROM sp_advertised_product_report
          WHERE marketplace_id = ? AND ad_group_id IN (%IN%)
            AND report_date >= DATE_SUB(UTC_DATE(), INTERVAL 30 DAY)
          GROUP BY ad_group_id`, marketplaceId, adGroupIds),
    ]);

    const byId = <T>(rows: RowDataPacket[], key: string, f: (r: RowDataPacket) => T): Map<string, T> =>
      new Map(rows.map((r) => [String(r[key]), f(r)]));
    const campaignOf = byId(campaigns, 'campaign_id', (r) => r);
    const groupOf = byId(adGroups, 'ad_group_id', (r) => r);
    const withKeywords = new Set(kwHolds.map((r) => String(r['ad_group_id'])));
    const withTargets = new Set(tgHolds.map((r) => String(r['ad_group_id'])));
    const salesOf = byId(sales, 'ad_group_id', (r) => Number(r['sales']) || 0);

    for (const [adGroupId, g] of groups) {
      const c = campaignOf.get(g.campaignId);
      const ag = groupOf.get(adGroupId);
      // Enabled and manual per the synced lists; unknown is never written into.
      if (!c || String(c['state']) !== 'ENABLED' || String(c['targeting']) !== 'MANUAL') continue;
      if (!ag || String(ag['state']) !== 'ENABLED') continue;
      index.candidates.push({
        campaignId: g.campaignId,
        campaignName: String(c['name'] ?? ''),
        adGroupId,
        adGroupName: String(ag['name'] ?? ''),
        asins: g.asins,
        sales30: salesOf.get(adGroupId) ?? 0,
        holdsKeywords: withKeywords.has(adGroupId),
        holdsTargets: withTargets.has(adGroupId),
        campaignStart: c['start'] == null ? null : String(c['start']),
      });
    }
    return index;
  },

  /**
   * Autopilot's harvest campaigns (one per parent ASIN) with the campaign's synced state.
   * Throws when the table cannot be read: a run that cannot tell whether a campaign exists
   * must not create a second one (the caller then falls back to today's behaviour).
   */
  async loadHarvestCampaigns(pool: Pool, marketplaceId: string): Promise<Map<string, HarvestCampaignRef>> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT h.parent_asin, h.campaign_id, h.campaign_name, h.keyword_ad_group_id, h.target_ad_group_id,
              h.advertised_asins,
              (SELECT MAX(UPPER(c.state)) FROM all_campaign_list c
                WHERE c.marketplace_id = h.marketplace_id AND c.campaign_id = h.campaign_id) AS state
         FROM autopilot_harvest_campaigns h
        WHERE h.marketplace_id = ?`,
      [marketplaceId],
    );
    const out = new Map<string, HarvestCampaignRef>();
    for (const r of rows as RowDataPacket[]) {
      const parent = String(r['parent_asin'] ?? '').toUpperCase();
      if (!parent || !r['campaign_id']) continue;
      out.set(parent, {
        parentAsin: parent,
        campaignId: String(r['campaign_id']),
        campaignName: String(r['campaign_name'] ?? harvestCampaignName(parent)),
        keywordAdGroupId: r['keyword_ad_group_id'] ? String(r['keyword_ad_group_id']) : null,
        targetAdGroupId: r['target_ad_group_id'] ? String(r['target_ad_group_id']) : null,
        asins: safeJsonArray(r['advertised_asins']).map((a) => a.toUpperCase()),
        state: r['state'] == null ? null : String(r['state']),
      });
    }
    return out;
  },

  /**
   * Harvest campaigns found by their NAME in the synced lists, for parents whose table row was
   * never written (the create succeeded but the save did not). Amazon refuses a second
   * campaign of the same name, so this keeps a later run from failing on it for ever.
   */
  async findHarvestCampaignsByName(pool: Pool, marketplaceId: string, parents: string[]): Promise<Map<string, HarvestCampaignRef>> {
    const out = new Map<string, HarvestCampaignRef>();
    if (!parents.length) return out;
    const nameOf = new Map(parents.map((p) => [harvestCampaignName(p), p.toUpperCase()]));
    const camps = await readIn(pool,
      `SELECT campaign_id, MAX(campaign_name) AS name, MAX(UPPER(state)) AS state FROM all_campaign_list
        WHERE marketplace_id = ? AND ad_type = 'SPONSORED_PRODUCTS' AND campaign_name IN (%IN%)
        GROUP BY campaign_id`, marketplaceId, [...nameOf.keys()]);
    if (!camps.length) return out;
    const groups = await readIn(pool,
      `SELECT campaign_id, ad_group_id, MAX(ad_group_name) AS name FROM advertising_campaign_ad_groups
        WHERE marketplace_id = ? AND campaign_id IN (%IN%) AND COALESCE(UPPER(ad_group_state), '') <> 'ARCHIVED'
        GROUP BY campaign_id, ad_group_id`, marketplaceId, camps.map((c) => String(c['campaign_id'])));
    for (const c of camps) {
      const parent = nameOf.get(String(c['name']));
      if (!parent || String(c['state']) === 'ARCHIVED') continue;
      const cid = String(c['campaign_id']);
      const groupNamed = (n: string): string | null => {
        const g = groups.find((x) => String(x['campaign_id']) === cid && String(x['name']) === n);
        return g ? String(g['ad_group_id']) : null;
      };
      out.set(parent, {
        parentAsin: parent, campaignId: cid, campaignName: String(c['name']),
        keywordAdGroupId: groupNamed(HARVEST_KEYWORD_AD_GROUP), targetAdGroupId: groupNamed(HARVEST_TARGET_AD_GROUP),
        asins: [], state: c['state'] == null ? null : String(c['state']),
      });
    }
    return out;
  },

  /** Saves (or replaces) the harvest campaign of a parent ASIN. Throws on failure. */
  async saveHarvestCampaign(pool: Pool, marketplaceId: string, c: HarvestCampaignRef & { dailyBudget: number | null }): Promise<void> {
    const now = nowSec();
    await pool.query(
      `INSERT INTO autopilot_harvest_campaigns
         (marketplace_id, parent_asin, campaign_id, campaign_name, keyword_ad_group_id, target_ad_group_id,
          advertised_asins, daily_budget, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         campaign_id = VALUES(campaign_id), campaign_name = VALUES(campaign_name),
         keyword_ad_group_id = VALUES(keyword_ad_group_id), target_ad_group_id = VALUES(target_ad_group_id),
         advertised_asins = VALUES(advertised_asins),
         daily_budget = COALESCE(VALUES(daily_budget), daily_budget), updated_at = VALUES(updated_at)`,
      [marketplaceId, c.parentAsin.toUpperCase(), c.campaignId, c.campaignName.slice(0, 255), c.keywordAdGroupId,
        c.targetAdGroupId, JSON.stringify([...new Set(c.asins.map((a) => a.toUpperCase()))]), c.dailyBudget, now, now],
    );
  },

  /**
   * Parent ASIN per child ASIN (upper case), from the listings, then the Sales and Traffic
   * report. A child with no known parent is left out (the caller uses the child itself).
   * Never throws.
   */
  async loadParentAsins(pool: Pool, marketplaceId: string, asins: string[]): Promise<Map<string, string>> {
    const out = new Map<string, string>();
    const wanted = [...new Set(asins.map((a) => a.toUpperCase()).filter(Boolean))];
    if (!wanted.length) return out;
    const rows = await readIn(pool,
      `SELECT 1 AS src, UPPER(asin1) AS child, MAX(UPPER(NULLIF(TRIM(parent_asin), ''))) AS parent FROM product_report_data
        WHERE marketplace_id = ? AND UPPER(asin1) IN (%IN%) GROUP BY UPPER(asin1)
       UNION ALL
       SELECT 2 AS src, UPPER(child_asin) AS child, MAX(UPPER(NULLIF(TRIM(parent_asin), ''))) AS parent FROM fba_sales_and_traffic_report
        WHERE marketplace_id = ? AND UPPER(child_asin) IN (%IN%) GROUP BY UPPER(child_asin)`,
      marketplaceId, wanted, 2);
    for (const r of [...rows].sort((a, b) => Number(a['src']) - Number(b['src']))) {
      const child = String(r['child'] ?? '');
      const parent = r['parent'] == null ? '' : String(r['parent']);
      // The listings first; a parent equal to the child says nothing new.
      if (child && parent && parent !== child && !out.has(child)) out.set(child, parent);
    }
    return out;
  },

  /**
   * The ASINs each ad group advertises with their last 30 days of ad sales (SP advertised-product
   * report), for "which child sold". Never throws.
   */
  async soldAsinsByAdGroup(pool: Pool, marketplaceId: string, adGroupIds: string[]): Promise<Map<string, Array<{ asin: string; sales: number }>>> {
    const out = new Map<string, Array<{ asin: string; sales: number }>>();
    const ids = [...new Set(adGroupIds.filter(Boolean).map(String))];
    if (!ids.length) return out;
    const rows = await readIn(pool,
      `SELECT ad_group_id, UPPER(advertised_asin) AS asin, COALESCE(SUM(sales14d), 0) AS sales
         FROM sp_advertised_product_report
        WHERE marketplace_id = ? AND ad_group_id IN (%IN%) AND NULLIF(advertised_asin, '') IS NOT NULL
          AND report_date >= DATE_SUB(UTC_DATE(), INTERVAL 30 DAY)
        GROUP BY ad_group_id, UPPER(advertised_asin)`, marketplaceId, ids);
    for (const r of rows) {
      const ag = String(r['ad_group_id']);
      const list = out.get(ag) ?? [];
      list.push({ asin: String(r['asin']), sales: Number(r['sales']) || 0 });
      out.set(ag, list);
    }
    return out;
  },

  /** Campaign ids every ACTIVE Autopilot strategy covers — the campaigns it manages. */
  async listManagedCampaignIds(dbName: string, marketplaceId: string): Promise<string[]> {
    const owned = await this.listOwnMasterIds(dbName, marketplaceId);
    if (!owned.size) return [];
    const pool = getTenantPool(dbName);
    const ids = [...owned];
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT campaign_list FROM master_rule_data
        WHERE marketplace_id = ? AND rule_status = 'ACTIVE' AND deleted_at IS NULL
          AND id IN (${ids.map(() => '?').join(',')})`,
      [marketplaceId, ...ids],
    ).catch(() => [[] as RowDataPacket[], null] as [RowDataPacket[], null]);
    const out = new Set<string>();
    for (const r of rows as RowDataPacket[]) {
      try {
        const list = JSON.parse(String(r['campaign_list'] ?? '{}')) as Record<string, unknown> | string[];
        for (const id of Array.isArray(list) ? list : Object.keys(list)) if (id) out.add(String(id));
      } catch { /* a malformed list manages nothing */ }
    }
    return [...out];
  },

  async supersedeOpenPlans(dbName: string, marketplaceId: string, exceptId: number): Promise<number> {
    const pool = getTenantPool(dbName);
    const [result] = await pool.query<ResultSetHeader>(
      `UPDATE autopilot_plans
       SET status = 'superseded'
       WHERE marketplace_id = ? AND id <> ? AND status IN ('pending', 'staged')`,
      [marketplaceId, exceptId],
    ).catch((err: Error) => {
      logger.warn(`autopilot-repo: supersedeOpenPlans failed for ${dbName}/${marketplaceId} - ${err.message}`);
      return [{ affectedRows: 0 } as ResultSetHeader, null] as [ResultSetHeader, null];
    });
    return result.affectedRows ?? 0;
  },
};
