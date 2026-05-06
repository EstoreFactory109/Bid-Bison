import {
  char,
  mysqlTable,
  varchar,
} from 'drizzle-orm/mysql-core';

export const sbTargetingReport = mysqlTable(
  'sb_targeting_report',
  {
    version: varchar('version', { length: 50 }),
  },
);
