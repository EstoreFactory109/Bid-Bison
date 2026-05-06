import {
  bigint,
  char,
  float,
  int,
  mysqlTable,
  text,
  varchar,
} from 'drizzle-orm/mysql-core';

export const negativeSellerFeedbacks = mysqlTable(
  'negative_seller_feedbacks',
  {
    id: int('id').primaryKey().autoincrement(),
    feedback_date: varchar('feedback_date', { length: 255 }),
    date: varchar('date', { length: 255 }),
    rating: float('rating').default(0),
    comments: text('comments'),
    response: varchar('response', { length: 255 }),
    order_id: varchar('order_id', { length: 255 }),
    rater_email: varchar('rater_email', { length: 255 }),
    status: int('status').default(0),
    created_at: bigint('created_at', { mode: 'number' }),
    updated_at: bigint('updated_at', { mode: 'number' }),
  },
);
