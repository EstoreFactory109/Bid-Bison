/**
 * Tester reports on B Mate (That Mouse, Oct/Nov 2026):
 *  1. "products not in any campaign": the popup's own list, live product ads, paging, and a
 *     reply that must say "not reliable" when a lookup contradicts the ad report;
 *  2. figures no lookup returned are caught in code (one re-ask, then a warning);
 *  3. a multi-part request is proposed in one go, "continue" resumes the rest, and
 *     "Ask me before small changes" holds small changes for Confirm.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db = { messages: [] as Row[], actions: new Map<number, Row>(), nextId: 1, queries: [] as Array<{ sql: string; params: unknown[] }>, confirmSmall: 0, pendingParts: null as string | null };

const query = vi.fn(async (sql: string, params: unknown[] = []) => {
  db.queries.push({ sql, params });
  if (sql.startsWith('INSERT INTO bmate_conversations')) return [{ insertId: 1 }];
  if (sql.startsWith('SELECT * FROM bmate_conversations')) return [[{ id: 1, user_id: 192, marketplace_id: 'ATVPDKIKX0DER', pending_parts: db.pendingParts }]];
  if (sql.startsWith('INSERT INTO bmate_messages')) {
    const id = db.nextId++;
    db.messages.push({ id, conversation_id: params[0], role: params[1], content: params[2], tool_calls: params[3], tool_call_id: params[4] });
    return [{ insertId: id }];
  }
  if (sql.includes('FROM (SELECT * FROM bmate_messages')) return [db.messages.map((m) => ({ ...m }))];
  if (sql.startsWith("SELECT content FROM bmate_messages WHERE conversation_id = ? AND role = 'tool'")) {
    return [db.messages.filter((m) => m['role'] === 'tool').map((m) => ({ content: m['content'] }))];
  }
  if (sql.startsWith('SELECT confirm_small_changes')) return [[{ confirm_small_changes: db.confirmSmall }]];
  if (sql.startsWith('UPDATE bmate_conversations SET pending_parts')) { db.pendingParts = params[0] as string | null; return [{ affectedRows: 1 }]; }
  if (sql.startsWith('INSERT INTO bmate_actions')) {
    const id = 100 + db.actions.size;
    db.actions.set(id, { id, tool: params[4], status: params[7] ?? 'question' });
    return [{ insertId: id }];
  }
  if (sql.startsWith('SELECT') || sql.startsWith('(SELECT')) return [[]];
  return [{ affectedRows: 0, insertId: 0 }];
});
vi.mock('../../config/db.js', () => ({ pool: { query: (sql: string, p?: unknown[]) => query(sql, p) } }));

const tenantQuery = vi.fn(async (_sql: string, _p?: unknown[]): Promise<unknown> => [[]]);
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query: (s: string, p?: unknown[]) => tenantQuery(s, p) })) }));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ db_name: 'esf_db_test', user_type: 3, seller_name: 'Test Seller' })) },
}));

const chatWithTools = vi.fn();
vi.mock('../../lib/ai-provider.js', () => ({
  aiProvider: { isEnabled: () => true, chatWithTools: (...a: unknown[]) => chatWithTools(...a), complete: vi.fn(async () => ({ content: '{"on_topic":true}' })) },
}));

const unadvList = vi.fn();
const liveAds = vi.fn();
vi.mock('../../services/unadvertised-products.service.js', () => ({
  unadvertisedProductsService: { list: (...a: unknown[]) => unadvList(...a), liveAds: (...a: unknown[]) => liveAds(...a) },
}));

const readTool = vi.fn(async (): Promise<unknown> => ({}));
const prepare = vi.fn(async (): Promise<unknown> => ({ summary: 'Campaign "A": pause it', args: { campaigns: [{ campaign_id: '1', state: 'PAUSED' }] } }));
const execute = vi.fn(async () => ({ affected_count: 1, failed_count: 0 }));
vi.mock('../../services/bmate-tools.service.js', async (orig) => {
  const real = await orig<typeof import('../../services/bmate-tools.service.js')>();
  return {
    ...real,
    normalizeCampaignArgs: async (_c: unknown, a: Row) => a,
    bmateReadTools: { ...real.bmateReadTools, list_campaigns: () => readTool() },
    bmateWriteTools: { ...real.bmateWriteTools, change_campaign: { prepare: () => prepare(), execute: () => execute() } },
    verifyOnAmazon: async () => ({ text: '', allShown: true, verdict: 'verified' }),
  };
});

const svc = await import('../../services/bmate.service.js');
const checks = await import('../../services/bmate-reply-checks.service.js');
const tools = await import('../../services/bmate-tools.service.js');
const unadv = await vi.importActual<typeof import('../../services/unadvertised-products.service.js')>('../../services/unadvertised-products.service.js');

const reply = (o: { content?: string; calls?: Array<{ name: string; args?: Row }> }) => ({
  content: o.content ?? '',
  toolCalls: (o.calls ?? []).map((c, i) => ({ id: `t${Math.random().toString(36).slice(2)}${i}`, name: c.name, arguments: JSON.stringify(c.args ?? {}) })),
  model: 'claude-sonnet-5-5', usage: { inputTokens: 10, outputTokens: 5 }, stopReason: 'end_turn',
});
const ctx = { userId: '192', dbName: 'esf_db_test', marketplaceId: 'A1F83G8C2ARO7P' };

beforeEach(() => {
  db.messages = []; db.actions = new Map(); db.nextId = 1; db.queries = []; db.confirmSmall = 0; db.pendingParts = null;
  chatWithTools.mockReset(); readTool.mockReset(); prepare.mockClear(); execute.mockClear(); tenantQuery.mockReset();
  tenantQuery.mockImplementation(async () => [[]]); unadvList.mockReset(); liveAds.mockReset();
});

const send = (message: string, conversation_id: number | null = null) => svc.bmateService.chat(7, { conversation_id, user_id: 192, marketplace_id: 'ATVPDKIKX0DER', message });

// ─── Issue 1 ─────────────────────────────────────────────────────────────────

describe('issue 1: products not advertised, live product ads, paging', () => {
  it('products_without_ads is the popup list (same service), filtered on stock, and never guesses while Amazon is read', async () => {
    unadvList.mockResolvedValueOnce({ count: 3, products: [
      { asin: 'B0H34BCS49', sku: 'S1', title: 'A', image: null, stock: 122 },
      { asin: 'B0H3F7MC5W', sku: 'S2', title: 'B', image: null, stock: 60 },
      { asin: 'B0H3F9C3TT', sku: 'S3', title: 'C', image: null, stock: 4 },
    ] });
    const out = await tools.bmateReadTools['products_without_ads']!(ctx, { min_units: 10 }) as Row;
    expect(unadvList).toHaveBeenCalledWith('192', ctx.marketplaceId, expect.objectContaining({ scope: 'any', all: true }));
    expect((out['products'] as Row[]).map((p) => [p['asin'], p['units_in_stock']])).toEqual([['B0H34BCS49', 122], ['B0H3F7MC5W', 60]]);
    expect(out['data_conflict']).toBeUndefined();

    unadvList.mockResolvedValueOnce({ count: 0, products: [], pending: true });
    expect(await tools.bmateReadTools['products_without_ads']!(ctx, { scope: 'no_running_campaign' })).toMatchObject({ status: 'still_reading_amazon' });
    expect(unadvList).toHaveBeenLastCalledWith('192', ctx.marketplaceId, expect.objectContaining({ scope: 'running' }));
  });

  it('a listed product that spent on ads is taken out and reported as a data conflict', async () => {
    unadvList.mockResolvedValueOnce({ count: 1, products: [{ asin: 'B0AAAAAAAA', sku: 'S1', title: 'A', image: null, stock: 50 }] });
    tenantQuery.mockImplementation(async (sql: string) => (sql.includes('FROM sp_advertised_product_report')
      ? [[{ ad_id: '9', asin: 'B0AAAAAAAA', campaign_id: '5', campaign: 'UK-JP-NINJA-3PACK-SP-Auto', spend: 3.2, last_day: '2026-11-06' }]]
      : [[]]));
    const out = await tools.bmateReadTools['products_without_ads']!(ctx, {}) as Row;
    expect(out['products']).toEqual([]);
    expect(String((out['data_conflict'] as Row)['note'])).toMatch(/NOT RELIABLE/);
  });

  it('list_product_ads reads Amazon live, includes archived when asked, and flags spend from an ad Amazon did not list', async () => {
    liveAds.mockResolvedValue({ readAt: Date.now(), skipped: [], ads: [
      { adId: '1', adType: 'SP', state: 'ENABLED', campaignId: 'c1', adGroupId: 'g1', asin: 'B0AAAAAAAA' },
      { adId: '2', adType: 'SP', state: 'ARCHIVED', campaignId: 'c2', adGroupId: 'g2', asin: 'B0AAAAAAAA' },
    ] });
    tenantQuery.mockImplementation(async (sql: string) => (sql.includes('FROM sp_advertised_product_report')
      ? [[{ ad_id: '77', asin: 'B0AAAAAAAA', campaign_id: 'c9', campaign: 'X', spend: 5, last_day: '2026-11-06' }]]
      : [[]]));
    const def = await tools.bmateReadTools['list_product_ads']!(ctx, { asin: 'b0aaaaaaaa' }) as Row;
    expect((def['product_ads'] as Row[]).map((r) => r['product_ad_id'])).toEqual(['1']);
    expect(def['other_states']).toMatch(/archived/);
    expect(def['data_conflict']).toBeDefined();
    const all = await tools.bmateReadTools['list_product_ads']!(ctx, { asin: 'B0AAAAAAAA', include_archived: true }) as Row;
    expect((all['product_ads'] as Row[]).map((r) => r['state'])).toEqual(['ENABLED', 'ARCHIVED']);
  });

  it('list_product_ads falls back to the local copy only when Amazon fails, and says so', async () => {
    liveAds.mockRejectedValue(new Error('429'));
    const out = await tools.bmateReadTools['list_product_ads']!(ctx, {}) as Row;
    expect(String(out['source'])).toMatch(/partial copy/);
    expect(String(out['reliability'])).toMatch(/can be missing/);
  });

  it('list_products pages with offset instead of repeating the first page', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => ({ asin: `B0P${String(i).padStart(7, '0')}`, sku: null, spend: 1, sales: 30 - i, orders: 1 }));
    tenantQuery.mockImplementation(async (sql: string) => (sql.includes('GROUP BY UPPER(advertised_asin) ORDER BY') ? [rows] : [[]]));
    const p1 = await tools.bmateReadTools['list_products']!(ctx, { limit: 20 }) as Row;
    const p2 = await tools.bmateReadTools['list_products']!(ctx, { limit: 20, offset: 20 }) as Row;
    expect((p1['result'] as Row)['next_offset']).toBe(20);
    expect((p2['products'] as Row[])[0]!['asin']).toBe('B0P0000020');
    expect((p2['products'] as Row[])).toHaveLength(10);
    expect(tools.BMATE_TOOLS.find((t) => t.name === 'list_products')!.parameters['properties']).toHaveProperty('offset');
  });

  it('unadvertised service: any-ad scope counts paused and archived ads, SB creatives by ASIN', () => {
    expect([...unadv.anyAdAsins([{ asin: 'b0a' }, { sku: 'S' }, {}], new Map([['S', 'B0B']]))].sort()).toEqual(['B0A', 'B0B']);
    expect(unadv.sbAdRows([{ adId: '1', state: 'paused', campaignId: 'c', adGroupId: 'g', creative: { asins: ['b0x', 'B0Y'] } }]).map((r) => r.asin)).toEqual(['B0X', 'B0Y']);
  });

  it('the reply is marked not reliable when a lookup reported a conflict', async () => {
    readTool.mockResolvedValue({ data_conflict: { note: 'NOT RELIABLE: the ad report shows ad spend for 1 product(s) (B0AAAAAAAA) that the product ad list does not account for. Tell the admin ...' } });
    chatWithTools
      .mockResolvedValueOnce(reply({ calls: [{ name: 'list_campaigns' }] }))
      .mockResolvedValueOnce(reply({ content: '| ASIN | Units |\n|---|---|\n| B0AAAAAAAA | no ads |' }));
    await send('Which campaigns have no ads?');
    expect(String(db.messages.at(-1)!['content'])).toMatch(/^This answer is not reliable: .*B0AAAAAAAA/);
  });
});

// ─── Issue 2 ─────────────────────────────────────────────────────────────────

describe('issue 2: no figure a lookup did not return', () => {
  it('finds figures on product lines that no tool result holds, ignoring ids, dates and periods', () => {
    const results = ['{"products":[{"asin":"B0H34BCS49","sku":"UK-JP-1","fba_fulfillable_units":45,"price":12.99}]}'];
    expect(checks.unsupportedFigures('| B0H34BCS49 | UK-JP-1 | 45 | £12.99 | 30 days |', results, ['UK-JP-1'])).toEqual([]);
    expect(checks.unsupportedFigures('B0H34BCS49: 84 units, sold 12 on 2026-11-01', results).map((f) => f.figure)).toEqual(['84', '12']);
    expect(checks.unsupportedFigures('Total stock is 999', results)).toEqual([]); // not a product line
  });

  it('asks once to replace unsupported figures, and keeps the fixed reply', async () => {
    readTool.mockResolvedValue({ products: [{ asin: 'B0H34BCS49', fba_fulfillable_units: 45 }] });
    chatWithTools
      .mockResolvedValueOnce(reply({ calls: [{ name: 'list_campaigns' }] }))
      .mockResolvedValueOnce(reply({ content: 'B0H34BCS49: 84 units in stock' }))
      .mockResolvedValueOnce(reply({ content: 'B0H34BCS49: 45 units in stock' }));
    await send('Stock of B0H34BCS49?');
    expect(chatWithTools).toHaveBeenCalledTimes(3);
    expect(JSON.stringify(chatWithTools.mock.calls[2]![0])).toMatch(/not available/);
    expect(db.messages.at(-1)!['content']).toBe('B0H34BCS49: 45 units in stock');
  });

  it('adds a warning when the second try still states a figure no lookup returned', async () => {
    readTool.mockResolvedValue({ products: [{ asin: 'B0H34BCS49', fba_fulfillable_units: 45 }] });
    chatWithTools
      .mockResolvedValueOnce(reply({ calls: [{ name: 'list_campaigns' }] }))
      .mockResolvedValue(reply({ content: 'B0H34BCS49: 88 units' }));
    await send('Stock of B0H34BCS49?');
    expect(chatWithTools).toHaveBeenCalledTimes(3);
    expect(String(db.messages.at(-1)!['content'])).toMatch(/Check before using: .*88/);
  });

  it('a result too big for the model is cut by rows, as valid JSON that says what is missing', () => {
    const big = { products: Array.from({ length: 400 }, (_, i) => ({ asin: `B0${i}`, title: 'x'.repeat(60) })) };
    const out = JSON.parse(svc.fitToolResult(big, 5000)) as Row;
    expect((out['products'] as unknown[]).length).toBeLessThan(400);
    expect((out['rows_cut'] as Row)['total']).toBe(400);
    expect(String((out['rows_cut'] as Row)['note'])).toMatch(/not available/);
  });

  it('stock and units say where they come from, or "not available" and why', () => {
    expect(tools.stockView({ qty: 45, source: 'FBA inventory report', asOf: '2026-11-12' })).toEqual({ fba_fulfillable_units: 45, stock_source: 'FBA inventory report', stock_as_of: '2026-11-12' });
    expect(String(tools.stockView(undefined, 'FBA row reads 0')['fba_fulfillable_units'])).toMatch(/^not available: FBA row reads 0/);
    expect(tools.unitsSold([{ date: '2026-11-01', units: 3 }, { date: '2026-11-02', units: 4 }], 'orders report', true)).toBe(7);
    expect(tools.unitsSold(undefined, undefined, true)).toBe(0);
    expect(String(tools.unitsSold(undefined, undefined, false))).toMatch(/^not available/);
  });

  it('get_product takes several products in one call', () => {
    const p = tools.BMATE_TOOLS.find((t) => t.name === 'get_product')!.parameters['properties'] as Row;
    expect(p).toHaveProperty('asins');
    expect(p).toHaveProperty('skus');
  });
});

// ─── Issue 3 ─────────────────────────────────────────────────────────────────

describe('issue 3: whole request, continue, ask before small changes', () => {
  const pauses = (n: number) => Array.from({ length: n }, (_, i) => ({ name: 'change_campaign', args: { campaign_id: String(i + 1), state: 'PAUSED' } }));

  it('proposes 3 pauses and 2 budgets in one reply', async () => {
    chatWithTools
      .mockResolvedValueOnce(reply({ calls: [...pauses(3), { name: 'change_campaign', args: { campaign_id: '4', daily_budget: 20 } }, { name: 'change_campaign', args: { campaign_id: '5', daily_budget: 30 } }] }))
      .mockResolvedValueOnce(reply({ content: 'Five cards are ready.' }));
    await send('Pause exactly these 3 campaigns, then change 2 budgets');
    expect(db.actions.size).toBe(5);
    expect(db.pendingParts).toBeNull();
  });

  it('past the limit, stores the rest, says what is left, and "continue" proposes it', async () => {
    chatWithTools
      .mockResolvedValueOnce(reply({ calls: pauses(12) }))
      .mockResolvedValueOnce(reply({ content: 'Ten cards are ready.' }));
    await send('Pause these 12 campaigns');
    expect(db.actions.size).toBe(svc.MAX_CARDS_PER_REPLY);
    expect(JSON.parse(String(db.pendingParts))).toHaveLength(2);
    expect(String(db.messages.at(-1)!['content'])).toMatch(/Not proposed yet[\s\S]*campaign id 11[\s\S]*continue/);

    chatWithTools
      .mockResolvedValueOnce(reply({ calls: pauses(12).slice(10) }))
      .mockResolvedValueOnce(reply({ content: 'The last two are ready.' }));
    await send('continue', 1);
    const sys = String((chatWithTools.mock.calls[2]![0] as Row[])[0]!['content']);
    expect(sys).toMatch(/The admin said to continue[\s\S]*change_campaign \{"campaign_id":"11"/);
    // Change tools are offered for "continue" (they used to be left out, so it was refused).
    expect((chatWithTools.mock.calls[2]![1] as Row[]).some((t) => t['name'] === 'change_campaign')).toBe(true);
    expect(db.actions.size).toBe(12);
    expect(db.pendingParts).toBeNull();
  });

  it('recognises continue and its synonyms only as a whole message', () => {
    for (const t of ['continue', 'Carry on.', 'ok, do the rest', 'go on please', 'keep going']) expect(checks.isContinue(t)).toBe(true);
    for (const t of ['continue the campaign X', 'how do I continue?', 'pause it']) expect(checks.isContinue(t)).toBe(false);
  });

  it('small changes run on their own by default, and wait for Confirm when the admin asked', async () => {
    prepare.mockResolvedValue({ summary: 'Pause 1', args: { campaigns: [{ campaign_id: '1', state: 'PAUSED' }] }, auto: true });
    chatWithTools.mockResolvedValueOnce(reply({ calls: pauses(1) })).mockResolvedValueOnce(reply({ content: 'Done.' }));
    await send('Pause campaign 1');
    expect(execute).toHaveBeenCalledTimes(1);

    db.confirmSmall = 1; db.actions = new Map();
    chatWithTools.mockResolvedValueOnce(reply({ calls: pauses(1) })).mockResolvedValueOnce(reply({ content: 'Waiting for Confirm.' }));
    await send('Pause campaign 1');
    expect(execute).toHaveBeenCalledTimes(1);
    expect([...db.actions.values()][0]!['status']).toBe('pending');
    expect(String((chatWithTools.mock.calls.at(-1)![0] as Row[])[0]!['content'])).toMatch(/Ask me before small changes/);
  });

  it('saves the setting per admin', async () => {
    await expect(svc.bmateSettings.set(7, true)).resolves.toMatchObject({ confirm_small_changes: true });
    const ins = db.queries.find((q) => q.sql.startsWith('INSERT INTO bmate_admin_settings'))!;
    expect(ins.params.slice(0, 2)).toEqual([7, 1]);
  });
});
