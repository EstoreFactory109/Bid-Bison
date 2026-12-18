/** Settings of the report files eStore Factory shares (crons/sharedDocuments.ts). No imports: db/queries.ts reads them too. */
export type SharedOrdersMode = 'own' | 'compare' | 'shared';
export type SharedMode = SharedOrdersMode;
export const ORDERS_EVENT = 'get_flat_file_all_orders_data_by_order_date_general';
export const LISTINGS_EVENT = 'get_merchant_listings_all_data';

const modeOf = (name: string): SharedMode => {
  const v = (process.env[name] ?? 'own').trim().toLowerCase();
  return v === 'compare' || v === 'shared' ? v : 'own';
};

/** BIDBISON_SHARED_ORDERS: own (default) | compare | shared. */
export function sharedOrdersMode(): SharedOrdersMode {
  return modeOf('BIDBISON_SHARED_ORDERS');
}

/** BIDBISON_SHARED_LISTINGS: own (default) | compare | shared. */
export function sharedListingsMode(): SharedMode {
  return modeOf('BIDBISON_SHARED_LISTINGS');
}

const waitHours = (): number => {
  const h = Number(process.env.SHARED_ORDERS_WAIT_HOURS ?? 12);
  return Number.isFinite(h) && h > 0 ? Math.floor(h * 3600) : 0;
};

/** Seconds a new orders event waits for a shared file before Amazon is asked (shared mode only; SHARED_ORDERS_WAIT_HOURS, default 12). */
export function sharedOrdersWaitSeconds(): number {
  return sharedOrdersMode() === 'shared' ? waitHours() : 0;
}

/** Event names held back for a shared file, with how long (seconds). */
export function sharedHolds(): Array<{ event: string; seconds: number }> {
  const out: Array<{ event: string; seconds: number }> = [];
  if (sharedOrdersMode() === 'shared' && waitHours() > 0) out.push({ event: ORDERS_EVENT, seconds: waitHours() });
  if (sharedListingsMode() === 'shared' && waitHours() > 0) out.push({ event: LISTINGS_EVENT, seconds: waitHours() });
  return out;
}
