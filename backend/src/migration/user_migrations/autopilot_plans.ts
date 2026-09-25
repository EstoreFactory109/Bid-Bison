import {
  bigint,
  index,
  int,
  mediumtext,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

/**
 * Every Autopilot plan ever produced, and what became of it. This is the audit trail that
 * answers "why did my bids change?" — without it the feature is unaccountable.
 *
 * LIFECYCLE (six states, not five — the extra one is forced by how preview works):
 *
 *   pending    → generated; nothing written to master_rule_data yet
 *   staged     → bulkApplyPreset ran with activate:false, so the masters exist but are
 *                INACTIVE and the rule engine ignores them; a dry-run has been enqueued
 *   applied    → those masters were flipped to ACTIVE
 *   discarded  → seller rejected it; the staged masters were deleted
 *   failed     → the circuit breaker tripped, or application errored
 *   superseded → a newer plan replaced it before it was acted on
 *
 * `staged` exists because rulePresetService.previewStrategy() needs a master_rule_id, which
 * only exists after the rows are written. There is no way to dry-run a strategy that does
 * not yet exist, so "generate → preview → apply" necessarily writes before the seller
 * approves. That is safe precisely because an INACTIVE master is never swept.
 *
 * Both `raw_plan` and `validated_plan` are kept. The diff between them is the only way to
 * see that the model is systematically producing out-of-range output — a prompt bug, and
 * one that is invisible if only the validated result survives.
 *
 * `applied_master_ids` and `superseded_master_ids` make revert a delete-and-restore of known
 * rows rather than a diff. Note what revert can and cannot do: it reverts CONFIGURATION,
 * never bids already written to Amazon. Restoring prior bid values would need a per-entity
 * snapshot before each run (day_parting_bid_state is the precedent for that).
 */
export const autopilotPlans = mysqlTable(
  'autopilot_plans',
  {
    id:                    int('id').primaryKey().autoincrement(),
    marketplace_id:        varchar('marketplace_id', { length: 50 }).notNull(),
    // One of the six lifecycle states above.
    status:                varchar('status', { length: 16 }).notNull(),
    // 'ai' | 'rule_based' — which planner produced it. The two populations must stay
    // separable: if AI cannot beat the rule-based thresholds on measured ACoS, it is not
    // earning its place in the product.
    source:                varchar('source', { length: 16 }),
    // 'weekly' | 'first' | 'manual'
    trigger:               varchar('trigger', { length: 16 }),
    // Exact planner input, so a bad plan can be replayed offline.
    snapshot:              mediumtext('snapshot'),
    // Raw model output, before validation.
    raw_plan:              mediumtext('raw_plan'),
    // Post-validator plan — what was actually acted on.
    validated_plan:        mediumtext('validated_plan'),
    // JSON array of { code, campaignId?, detail } for everything the guard dropped or
    // clamped. Rising frequency of a code is the primary signal that the prompt is wrong.
    rejections:            text('rejections'),
    applied_master_ids:    text('applied_master_ids'),
    superseded_master_ids: text('superseded_master_ids'),
    model:                 varchar('model', { length: 64 }),
    input_tokens:          int('input_tokens'),
    output_tokens:         int('output_tokens'),
    error:                 text('error'),
    created_at:            bigint('created_at', { mode: 'number' }),
    staged_at:             bigint('staged_at', { mode: 'number' }),
    applied_at:            bigint('applied_at', { mode: 'number' }),
  },
  (table) => [
    index('idx-autopilot_plans-mkt_status').on(table.marketplace_id, table.status),
    index('idx-autopilot_plans-created_at').on(table.created_at),
  ],
);
