import { bigint, float, int, mysqlTable, text, uniqueIndex, varchar } from 'drizzle-orm/mysql-core';

/**
 * Autopilot's harvest campaigns: one exact-match Sponsored Products campaign per PARENT ASIN
 * ("BB Harvest | <parent ASIN> | Exact"), created by Autopilot's keyword harvesting for
 * winners from automatic campaigns (utils/harvest-campaign.util.ts). This table is how a later
 * run finds the campaign again.
 *
 * `parent_asin` is the child ASIN itself when no parent is known. `advertised_asins` is a JSON
 * array of the child ASINs the campaign advertises (product ads in both ad groups). An ad
 * group id is NULL when Amazon refused that ad group. `daily_budget` is the budget it was
 * created with (marketplace currency). Times are unix SECONDS.
 */
export const autopilotHarvestCampaigns = mysqlTable(
  'autopilot_harvest_campaigns',
  {
    id:                  int('id').primaryKey().autoincrement(),
    marketplace_id:      varchar('marketplace_id', { length: 50 }).notNull(),
    parent_asin:         varchar('parent_asin', { length: 20 }).notNull(),
    campaign_id:         varchar('campaign_id', { length: 50 }).notNull(),
    campaign_name:       varchar('campaign_name', { length: 255 }),
    keyword_ad_group_id: varchar('keyword_ad_group_id', { length: 50 }),
    target_ad_group_id:  varchar('target_ad_group_id', { length: 50 }),
    advertised_asins:    text('advertised_asins'),
    daily_budget:        float('daily_budget'),
    created_at:          bigint('created_at', { mode: 'number' }).notNull(),
    updated_at:          bigint('updated_at', { mode: 'number' }),
  },
  (table) => [
    uniqueIndex('udx_autopilot_harvest_campaigns_parent').on(table.marketplace_id, table.parent_asin),
  ],
);
