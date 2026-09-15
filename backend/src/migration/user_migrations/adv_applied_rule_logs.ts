import {
  bigint,
  char,
  date,
  float,
  index,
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
  (table) => [
    // This table had no index but its primary key, and it is the biggest one a tenant
    // accumulates — every rule run appends a row per entity it touched, so a live
    // account reaches hundreds of thousands within months.
    //
    // Every read here filters by marketplace and a rule, which without an index means
    // scanning the whole table AND reading each row's full width (two TEXT columns
    // among them) until the matching rows turn up. Measured on a 593k-row tenant:
    // COUNT(*) 1.9s, but the same filter selecting the actual columns took 87s —
    // enough that the log modal timed out at the proxy and showed a failure rather
    // than logs. The count was fast for the same reason the select was slow: it never
    // had to read the rows.
    //
    // created_at is the trailing column so the ORDER BY the log list uses is served by
    // the index too, rather than sorting the matches afterwards.
    index('idx-applied_rule_logs-mkt_master_created')
      .on(table.marketplace_id, table.master_rule_id, table.created_at),
    // The per-sub-rule view filters by rule_id instead of the master.
    index('idx-applied_rule_logs-mkt_rule_created')
      .on(table.marketplace_id, table.rule_id, table.created_at),
    // getActionLogs groups by date across a marketplace, and several callers pass a
    // date range with no rule at all.
    index('idx-applied_rule_logs-mkt_date').on(table.marketplace_id, table.date),
  ],
);
