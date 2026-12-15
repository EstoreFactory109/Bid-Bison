import {
  bigint,
  float,
  index,
  int,
  mysqlTable,
  text,
  uniqueIndex,
  varchar,
} from 'drizzle-orm/mysql-core';

/**
 * One row per AI check: a pass of the AI Strategies / Autopilot bid engine over one
 * marketplace. It exists so the seller can see, in numbers, that the AI looked at their
 * account — including the checks that changed nothing, which are the ones that used to leave
 * no trace at all.
 *
 * Counts are DISTINCT keywords/targets (a strategy's tiers all walk the same keywords, so
 * counting rows would multiply them). `left_alone` is what is left over: looked at, matched
 * nothing worth acting on. Kept forever; one row every 48 hours per marketplace is trivial.
 * `created_at` / `finished_at` are unix SECONDS.
 */
export const aiCheckRuns = mysqlTable(
  'ai_check_runs',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    /** running | done | failed */
    status:         varchar('status', { length: 12 }).notNull(),
    /** schedule = the 48-hour sweep, manual = the seller pressed "Run now". */
    trigger:        varchar('trigger', { length: 12 }).notNull(),
    strategies:     int('strategies').notNull().default(0),
    campaigns:      int('campaigns').notNull().default(0),
    /** Campaigns the checked strategies hold; `campaigns` is how many of them were looked at. */
    campaigns_in_scope: int('campaigns_in_scope').notNull().default(0),
    /** JSON [{ campaign_id, campaign_name, reason }]: in scope but not looked at, and why. */
    skipped_campaigns: text('skipped_campaigns'),
    seen:           int('seen').notNull().default(0),
    raised:         int('raised').notNull().default(0),
    lowered:        int('lowered').notNull().default(0),
    /** Left untouched because an earlier change is still being measured. */
    measuring:      int('measuring').notNull().default(0),
    /** Left untouched because an earlier change worked. */
    kept:           int('kept').notNull().default(0),
    left_alone:     int('left_alone').notNull().default(0),
    /** Keywords in the comparison group: never changed by AI bid rules, measured against. */
    holdout:        int('holdout').notNull().default(0),
    /** Changes the AI wanted but held back (thin evidence, the seller's own lower bid...). */
    held:           int('held').notNull().default(0),
    /** Keywords with spend and no sale yet that no rule could act on: the reason is in bid_decisions. */
    watching:       int('watching').notNull().default(0),
    /** SP campaigns whose Top of Search boost the AI raised / lowered (services/placement-tuner.service.ts). */
    placement_raised:  int('placement_raised').notNull().default(0),
    placement_lowered: int('placement_lowered').notNull().default(0),
    /** Earlier changes whose result came in during this check. */
    judged_worked:  int('judged_worked').notNull().default(0),
    judged_flat:    int('judged_flat').notNull().default(0),
    judged_worse:   int('judged_worse').notNull().default(0),
    /**
     * JSON CheckBuckets (utils/ai-check.util.ts partitionCheck): every checked keyword in exactly
     * one group, so the report adds up. NULL on checks from before it was recorded (bucketsOfRun
     * rebuilds those from the columns).
     */
    buckets:        text('buckets'),
    /** One plain-words sentence for the seller. */
    headline:       varchar('headline', { length: 500 }),
    created_at:     bigint('created_at', { mode: 'number' }).notNull(),
    finished_at:    bigint('finished_at', { mode: 'number' }),
  },
  (table) => [
    index('idx-ai_check_runs-mkt_created').on(table.marketplace_id, table.created_at),
  ],
);

/**
 * What the AI decided about one keyword/target in one check — only the decisions a seller
 * would ask about: a bid raised or lowered, a change held while it is measured, a change
 * kept because it worked. Keywords that were simply fine are counted in `ai_check_runs`,
 * not written here (that would be every keyword, every 48 hours, for nothing).
 *
 * `metrics` is the numbers the decision was made on (JSON), so a later check — and later,
 * the AI's own memory — can compare what was expected with what happened.
 */
export const bidDecisions = mysqlTable(
  'bid_decisions',
  {
    id:             int('id').primaryKey().autoincrement(),
    check_id:       int('check_id').notNull(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    /** SP | SB | SD */
    ad_type:        varchar('ad_type', { length: 4 }),
    entity_id:      varchar('entity_id', { length: 64 }).notNull(),
    entity_label:   varchar('entity_label', { length: 255 }),
    match_type:     varchar('match_type', { length: 50 }),
    campaign_id:    varchar('campaign_id', { length: 50 }),
    campaign_name:  varchar('campaign_name', { length: 255 }),
    /**
     * raise | lower | measuring | kept | holdout (comparison group: decided, not sent) |
     * held (a change the AI wanted and held back, with why) | watching (spend, no sale yet, and
     * why no rule acted on it)
     */
    action:         varchar('action', { length: 12 }).notNull(),
    old_bid:        float('old_bid'),
    new_bid:        float('new_bid'),
    /** One plain-words line, written for the seller. */
    reason:         varchar('reason', { length: 500 }),
    metrics:        text('metrics'),
    /** The strategy (master_rule_data.id) that made the call. */
    master_rule_id: int('master_rule_id'),
    created_at:     bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    index('idx-bid_decisions-check').on(table.check_id),
    index('idx-bid_decisions-entity').on(table.marketplace_id, table.entity_id, table.created_at),
  ],
);

/**
 * The verdict on one earlier bid change, written once when enough data has come in to judge
 * it. This is the AI's track record — `worked` / `flat` / `worse` over time is what the
 * seller-facing success rate and, in a later phase, the AI's memory are built from.
 *
 * One row per (entity, change date): the unique key makes the write idempotent, so a verdict
 * reached on two consecutive checks is still recorded once.
 */
export const bidOutcomes = mysqlTable(
  'bid_outcomes',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    ad_type:        varchar('ad_type', { length: 4 }),
    entity_id:      varchar('entity_id', { length: 64 }).notNull(),
    /** YYYY-MM-DD the bid was changed. */
    changed_on:     varchar('changed_on', { length: 10 }).notNull(),
    master_rule_id: int('master_rule_id'),
    /** raise | lower */
    direction:      varchar('direction', { length: 8 }).notNull(),
    old_bid:        float('old_bid'),
    new_bid:        float('new_bid'),
    /** worked | flat | worse */
    verdict:        varchar('verdict', { length: 8 }).notNull(),
    acos_before:    float('acos_before'),
    acos_after:     float('acos_after'),
    sales_per_day_before: float('sales_per_day_before'),
    sales_per_day_after:  float('sales_per_day_after'),
    reason:         varchar('reason', { length: 500 }),
    created_at:     bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uniq-bid_outcomes-change').on(table.marketplace_id, table.entity_id, table.changed_on),
  ],
);

/**
 * Per-marketplace switches for the AI's bid engine that are not Autopilot settings (AI
 * strategies run without Autopilot too). `holdout_off` = 1: the seller turned the comparison
 * group off, so every keyword may be changed and the impact shows "not measured".
 */
export const aiSettings = mysqlTable(
  'ai_settings',
  {
    marketplace_id: varchar('marketplace_id', { length: 50 }).primaryKey(),
    holdout_off:    int('holdout_off').default(0).notNull(),
    updated_at:     bigint('updated_at', { mode: 'number' }),
  },
);

/**
 * Keywords / targets the seller locked: no AI strategy or Autopilot bid rule changes them, ever,
 * until unlocked (ad expert, Nov 2026). One row per locked keyword.
 */
export const aiKeywordLocks = mysqlTable(
  'ai_keyword_locks',
  {
    id:             int('id').primaryKey().autoincrement(),
    marketplace_id: varchar('marketplace_id', { length: 50 }).notNull(),
    entity_id:      varchar('entity_id', { length: 64 }).notNull(),
    ad_type:        varchar('ad_type', { length: 4 }),
    locked_by:      int('locked_by'),
    created_at:     bigint('created_at', { mode: 'number' }).notNull(),
  },
  (table) => [
    uniqueIndex('uniq-ai_keyword_locks-entity').on(table.marketplace_id, table.entity_id),
  ],
);
