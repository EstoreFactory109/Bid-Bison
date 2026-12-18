/** Settings of the orders files eStore Factory shares (crons/sharedDocuments.ts). No imports: db/queries.ts reads them too. */
export type SharedOrdersMode = 'own' | 'compare' | 'shared';
export const ORDERS_EVENT = 'get_flat_file_all_orders_data_by_order_date_general';

/** BIDBISON_SHARED_ORDERS: own (default) | compare | shared. */
export function sharedOrdersMode(): SharedOrdersMode {
  const v = (process.env.BIDBISON_SHARED_ORDERS ?? 'own').trim().toLowerCase();
  return v === 'compare' || v === 'shared' ? v : 'own';
}

/** Seconds a new orders event waits for a shared file before Amazon is asked (shared mode only; SHARED_ORDERS_WAIT_HOURS, default 12). */
export function sharedOrdersWaitSeconds(): number {
  if (sharedOrdersMode() !== 'shared') return 0;
  const h = Number(process.env.SHARED_ORDERS_WAIT_HOURS ?? 12);
  return Number.isFinite(h) && h > 0 ? Math.floor(h * 3600) : 0;
}
