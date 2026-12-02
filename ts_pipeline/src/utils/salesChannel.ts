/**
 * Which Amazon store an order line was sold on, from the orders report's `sales_channel`.
 *
 * The orders report (GET_FLAT_FILE_ALL_ORDERS_DATA_BY_ORDER_DATE_GENERAL) is requested for
 * ONE marketplace, but for a unified account Amazon returns the orders of every store in
 * the region: a US request also carries Amazon.ca / Amazon.com.mx / Amazon.com.br orders,
 * a UK request Amazon.de / .fr / .sa ... (Dec 2026: 28 accounts; KultureGames US Total
 * Sales 18.9% above Seller Central, the CAD and MXN prices added as dollars).
 *
 * The channel names are the ones seen in the saved reports. FAIL-SAFE: a line is dropped
 * only when its channel is a KNOWN store of ANOTHER marketplace. An unknown channel, an
 * empty one, or a "Non-Amazon ..." (multi-channel fulfilment) line is kept, so a channel
 * spelled differently from this list can never empty a marketplace's sales.
 */
export const SALES_CHANNEL_BY_MARKETPLACE: Record<string, string> = {
  ATVPDKIKX0DER:  'Amazon.com',
  A2EUQ1WTGCTBG2: 'Amazon.ca',
  A1AM78C64UM0Y8: 'Amazon.com.mx',
  A2Q3Y263D00KWC: 'Amazon.com.br',
  A1F83G8C2ARO7P: 'Amazon.co.uk',
  A1PA6795UKMFR9: 'Amazon.de',
  A13V1IB3VIYZZH: 'Amazon.fr',
  APJ6JRA9NG5V4:  'Amazon.it',
  A1RKKUPIHCS9HS: 'Amazon.es',
  A1805IZSGTT6HS: 'Amazon.nl',
  AMEN7PMS3EDWL:  'Amazon.com.be',
  A28R8C7NBKEWEA: 'Amazon.ie',
  A2NODRKZP88ZB9: 'Amazon.se',
  A1C3SOZRARQ6R3: 'Amazon.pl',
  A2VIGQ35RCS4UG: 'Amazon.ae',
  A17E79C6D8DWNP: 'Amazon.sa',
  A21TJRUUN4KGV:  'Amazon.in',
};

const MARKETPLACE_BY_CHANNEL = new Map(
  Object.entries(SALES_CHANNEL_BY_MARKETPLACE).map(([m, ch]) => [ch.toLowerCase(), m]),
);

/** True when the line was sold on another marketplace's Amazon store (see above). */
export function isForeignSalesChannel(channel: unknown, marketplaceId: string): boolean {
  const owner = MARKETPLACE_BY_CHANNEL.get(String(channel ?? '').trim().toLowerCase());
  return owner !== undefined && owner !== marketplaceId;
}

/** The other marketplaces' store names, for a cleanup DELETE ... IN (...). */
export function foreignSalesChannels(marketplaceId: string): string[] {
  return Object.entries(SALES_CHANNEL_BY_MARKETPLACE).filter(([m]) => m !== marketplaceId).map(([, ch]) => ch);
}
