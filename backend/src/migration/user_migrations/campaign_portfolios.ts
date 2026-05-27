import {
  bigint,
  char,
  date,
  float,
  int,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';

export const campaignPortfolios = mysqlTable(
  'campaign_portfolios',
  {
    id: int('id').primaryKey().autoincrement(),
    portfolio_id: varchar('portfolio_id', { length: 255 }),
    name: varchar('name', { length: 255 }),
    state: varchar('state', { length: 20 }),
    in_budget: int('in_budget').default(0),
    amount: float('amount').default(0),
    start_date: date('start_date', { mode: 'string' }),
    end_date: date('end_date', { mode: 'string' }),
    currency_code: varchar('currency_code', { length: 20 }),
    policy: varchar('policy', { length: 50 }),
    marketplace_name: varchar('marketplace_name', { length: 50 }),
    marketplace_id: varchar('marketplace_id', { length: 50 }),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
);
