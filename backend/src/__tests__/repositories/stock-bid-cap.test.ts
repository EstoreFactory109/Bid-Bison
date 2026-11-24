/**
 * A stock rule's max bid band caps every SP bid sent for the ad groups advertising a low-stock
 * product, through the same last-line guard as the account max bid (the lower of the two wins),
 * and the resolver the rule engine and manual edits use.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

let accountRows: Array<Record<string, unknown>> = [];
let capRows: Array<Record<string, unknown>> = [];
let pctRows: Array<Record<string, unknown>> = [];
const query = vi.fn(async (sql: string, _p?: unknown) => {
  if (sql.includes('FROM account_max_bids')) return [accountRows, null];
  if (sql.includes('FROM stock_bid_caps')) return [capRows, null];
  if (sql.includes('FROM stock_bid_pct_caps')) return [pctRows, null];
  if (sql.includes('SELECT keyword_id, ad_group_id FROM all_targeting_list')) return [[{ keyword_id: 'k9', ad_group_id: 'agLow' }], null];
  return [[], null];
});
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query: (s: string, p?: unknown) => query(s, p) }) }));
vi.mock('../../services/user-db-migration.service.js', () => ({ maxBidSchemaService: { ensureForTenant: async () => undefined } }));
vi.mock('../../repositories/sd-bid-control.repository.js', () => ({ sdBidControlRepository: { controlledAdGroups: async () => new Map() } }));

const { capBidsForAmazon, maxBidResolver, clearMaxBidCache } = await import('../../repositories/max-bid.repository.js');
const { clearStockCapCache } = await import('../../repositories/stock-bid-cap.repository.js');

type Item = { keywordId?: string; adGroupId?: string; bid: number };
const send = (items: Item[]) => capBidsForAmazon('db', 'A1F83G8C2ARO7P', 'SP', items, {
  bidOf: (i) => i.bid, withBid: (i, bid) => ({ ...i, bid }),
});

beforeEach(() => {
  clearMaxBidCache();
  clearStockCapCache();
  accountRows = [];
  pctRows = [];
  capRows = [{ ad_group_id: 'agLow', asin: 'B0LOW', max_bid: 0.13, days_of_cover: 7, rule_id: 2 }];
});

describe('capBidsForAmazon with stock caps', () => {
  it('holds bids in a capped ad group at the band, leaves others alone', async () => {
    const out = await send([{ keywordId: 'k1', adGroupId: 'agLow', bid: 0.18 }, { keywordId: 'k2', adGroupId: 'agOther', bid: 0.18 }]);
    expect(out.map((i) => i.bid)).toEqual([0.13, 0.18]);
  });

  it('finds the ad group of a bid sent without one', async () => {
    const out = await send([{ keywordId: 'k9', bid: 0.2 }]);
    expect(out[0]!.bid).toBe(0.13);
  });

  it('the lower of the account max and the stock cap wins', async () => {
    accountRows = [{ ad_type: 'SP', max_bid: 0.1, lower_existing: 0 }];
    const out = await send([{ keywordId: 'k1', adGroupId: 'agLow', bid: 0.18 }, { keywordId: 'k2', adGroupId: 'agOther', bid: 0.18 }]);
    expect(out.map((i) => i.bid)).toEqual([0.1, 0.1]);
  });

  it('fails open when the caps cannot be read', async () => {
    query.mockImplementationOnce(async () => [[], null]).mockImplementationOnce(async () => { throw new Error('boom'); });
    const out = await send([{ keywordId: 'k1', adGroupId: 'agLow', bid: 0.18 }]);
    expect(out[0]!.bid).toBe(0.18);
  });

  it('no table yet means no caps', async () => {
    query.mockImplementationOnce(async () => [[], null]).mockImplementationOnce(async () => { throw Object.assign(new Error('no table'), { code: 'ER_NO_SUCH_TABLE' }); });
    const out = await send([{ keywordId: 'k1', adGroupId: 'agLow', bid: 0.18 }]);
    expect(out[0]!.bid).toBe(0.18);
  });
});

describe('percent band caps (per keyword)', () => {
  beforeEach(() => { pctRows = [{ keyword_id: 'k1', asin: 'B0LOW', max_bid: 0.09, bid_pct: 50, days_of_cover: 9, rule_id: 2 }]; });

  it('holds a keyword at its own cap, the lower of it and the ad group cap', async () => {
    const out = await send([{ keywordId: 'k1', adGroupId: 'agLow', bid: 0.18 }, { keywordId: 'k2', adGroupId: 'agOther', bid: 0.18 }, { keywordId: 'k1', adGroupId: 'agOther', bid: 0.18 }]);
    expect(out.map((i) => i.bid)).toEqual([0.09, 0.18, 0.09]);
  });

  it('the resolver applies it only when given the keyword id', async () => {
    const maxOf = await maxBidResolver('db', 'A1F83G8C2ARO7P');
    expect(maxOf('SP', 'c1', 'agOther', 'k1')).toBe(0.09);
    expect(maxOf('SP', 'c1', 'agLow', 'k1')).toBe(0.09);
    expect(maxOf('SP', 'c1', 'agLow', 'k2')).toBe(0.13);
    expect(maxOf('SD', 'c1', 'agLow', 'k1')).toBeNull();
  });
});

describe('maxBidResolver with stock caps', () => {
  it('gives the band cap for an SP ad group, never for SB/SD', async () => {
    const maxOf = await maxBidResolver('db', 'A1F83G8C2ARO7P');
    expect(maxOf('SP', 'c1', 'agLow')).toBe(0.13);
    expect(maxOf('SP', 'c1', 'agOther')).toBeNull();
    expect(maxOf('SP', 'c1')).toBeNull();
    expect(maxOf('SD', 'c1', 'agLow')).toBeNull();
  });
});
