import {
  bigint,
  char,
  date,
  float,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const advAppliedRuleLogs = mysqlTable(
  'adv_applied_rule_logs',
  {
    id: int('id').primaryKey().autoincrement(),
    date: date('date', { mode: 'string' }),
    rule_type: varchar('rule_type', { length: 50 }),
    rule_id: int('rule_id'),
    master_rule_id: int('master_rule_id'),
    advertising_type: varchar('advertising_type', { length: 30 }),
    campaign_id: varchar('campaign_id', { length: 50 }),
    campaign_name: varchar('campaign_name', { length: 255 }),
    ad_group_id: varchar('ad_group_id', { length: 50 }),
    ad_group_name: varchar('ad_group_name', { length: 255 }),
    target_id: varchar('target_id', { length: 50 }),
    target_text: varchar('target_text', { length: 200 }),
    targeting_expression_type: varchar('targeting_expression_type', { length: 50 }),
    targeting_expression_value: varchar('targeting_expression_value', { length: 50 }),
    keyword_id: varchar('keyword_id', { length: 50 }),
    keyword_text: varchar('keyword_text', { length: 200 }),
    match_type: varchar('match_type', { length: 50 }),
    // Inventory-guard rules act on a PRODUCT, not a keyword or target: the ASIN is
    // the only identifier that means anything to the seller reading the log.
    // (Those rows also carry the SP product-ad id in target_id; target_text stays
    // empty, since no keyword or target is involved.)
    asin: varchar('asin', { length: 50 }),
    old_bid: float('old_bid'),
    new_bid: float('new_bid'),
    old_budget: float('old_budget'),
    new_budget: float('new_budget'),
    display_change_text: text('display_change_text'),
    remark: text('remark'),
    marketplace_id: varchar('marketplace_id', { length: 50 }),
    marketplace_name: varchar('marketplace_name', { length: 50 }),
    profile_id: varchar('profile_id', { length: 30 }),
    // Stores the execution outcome as a string
    // ('success' | 'dry_run' | 'failed' | 'skipped').
    // Was historically int(default 0), which silently coerced those strings to 0 and
    // lost the Applied/Test/Failed distinction. Existing tenants are widened at
    // runtime by ensureAppliedRuleLogSchema (workers/*), which the migration
    // runner cannot do (it only ADDs missing columns, never MODIFYs types).
    status: varchar('status', { length: 20 }),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
);
