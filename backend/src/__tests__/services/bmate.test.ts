/**
 * B Mate's safety rails, without a database or the model:
 *   - every tool is either a read or a write, and every write has a prepare AND an execute
 *     (so the model's call can only ever PROPOSE a change);
 *   - a finished change is described from Amazon's real per-item result.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));

const { BMATE_TOOLS, bmateReadTools, bmateWriteTools, outcomeLine, toolKind, cleanQuestion } = await import('../../services/bmate-tools.service.js');

describe('B Mate tools', () => {
  it('has unique names and a handler for each, writes split into prepare + execute', () => {
    const names = BMATE_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of BMATE_TOOLS) {
      if (t.kind === 'read') expect(typeof bmateReadTools[t.name]).toBe('function');
      else if (t.kind === 'ask') expect(['ask_admin', 'pick_products']).toContain(t.name);
      else {
        expect(typeof bmateWriteTools[t.name]?.prepare).toBe('function');
        expect(typeof bmateWriteTools[t.name]?.execute).toBe('function');
      }
    }
    expect(toolKind('change_keyword_bids')).toBe('write');
    expect(toolKind('list_campaigns')).toBe('read');
    expect(toolKind('drop_table')).toBeNull();
  });

  it('every change tool says it only proposes, so the model never claims it is done', () => {
    for (const t of BMATE_TOOLS.filter((x) => x.kind === 'write')) {
      expect(t.description).toMatch(/Propose|Changes nothing/);
    }
  });
});

describe('outcomeLine', () => {
  it('reports what Amazon accepted, not what was attempted', () => {
    expect(outcomeLine({ affected_count: 3, failed_count: 0, actions: [] })).toEqual({ ok: true, text: 'Done. Amazon accepted 3 change(s).' });
    expect(outcomeLine({ affected_count: 0, failed_count: 2, actions: [{ status: 'failed', error: 'INVALID_ARGUMENT' }] }))
      .toEqual({ ok: false, text: 'Amazon did not accept it: INVALID_ARGUMENT' });
    expect(outcomeLine({ affected_count: 2, failed_count: 1, actions: [{ status: 'failed', error: 'X' }] }).text).toMatch(/2 done, 1 not accepted/);
  });
});

describe('B Mate writing rules', () => {
  it('tells the model never to use em or en dashes', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../../services/bmate.service.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/Never use the em dash or en dash character/);
  });
});

describe('ask_admin, questions with clickable options', () => {
  it('keeps 2 to 4 distinct, short options', () => {
    const q = cleanQuestion({
      question: 'Which campaign should get the new budget?',
      options: [{ label: 'Shoes Auto', description: 'spends the most' }, { label: 'shoes auto' }, { label: 'Brand Exact' }, { label: 'A' }, { label: 'B' }, { label: 'C' }],
    });
    expect(q.options.map((o) => o.label)).toEqual(['Shoes Auto', 'Brand Exact', 'A', 'B']);
    expect(q.multi_select).toBe(false);
  });

  it('refuses a question without real choices', () => {
    expect(() => cleanQuestion({ question: 'Which one?', options: [{ label: 'Only' }] })).toThrow(/at least 2/);
    expect(() => cleanQuestion({ question: '', options: [{ label: 'A' }, { label: 'B' }] })).toThrow();
  });
});

describe('B Mate scope', () => {
  it('tells the model to refuse anything outside this account and Bid Bison', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../../services/bmate.service.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/ONLY this seller's Amazon account/);
    expect(src).toMatch(/MIXES in-scope requests with out-of-scope ones/);
    expect(src).toMatch(/ASK with the ask_admin tool/);
  });
});

describe('B Mate off-topic guard', () => {
  it('spots code in a reply', async () => {
    const { looksLikeCode } = await import('../../services/bmate.service.js');
    expect(looksLikeCode('Here you go:\n```html\n<p>hi</p>\n```')).toBe(true);
    expect(looksLikeCode('<!DOCTYPE html><html><body></body></html>')).toBe(true);
    expect(looksLikeCode('<nav style="color: red">Home</nav>')).toBe(true);
    expect(looksLikeCode('def sort_list(items):\n    return sorted(items)')).toBe(true);
    expect(looksLikeCode('function hello() { console.log(1) }')).toBe(true);
  });

  it('leaves normal account answers alone', async () => {
    const { looksLikeCode } = await import('../../services/bmate.service.js');
    expect(looksLikeCode('Spend £1,240, sales £4,980, ACoS 24.9%. ACoS < 30% is your goal.')).toBe(false);
    expect(looksLikeCode('- MIXED-PACK-SP-Auto: spend £320\n- CH-GLORY-JUMBOPACK: spend £210')).toBe(false);
    expect(looksLikeCode('Select a campaign from the list and I will raise its budget.')).toBe(false);
  });

  it('refuses in one line naming the seller', async () => {
    const { offTopicReply } = await import('../../services/bmate.service.js');
    const line = offTopicReply('Jack Stone');
    expect(line).toContain("I can only help with Jack Stone's Amazon ads and Bid Bison.");
    expect(line).not.toMatch(/[–—]/);
  });
});

describe('B Mate covers the manual actions', () => {
  it('has a change tool for every manual job in the app', () => {
    const writes = new Set(BMATE_TOOLS.filter((t) => t.kind === 'write').map((t) => t.name));
    for (const n of [
      'change_keyword_bids', 'pause_or_enable_keywords', 'change_campaign', 'change_campaign_settings', 'change_placement',
      'change_ad_group', 'pause_or_enable_product_ads', 'create_sp_campaign', 'add_keywords', 'add_product_targets',
      'add_negative_keywords', 'remove_negatives', 'create_portfolio', 'change_portfolio', 'apply_ai_strategy',
      'change_ai_strategy', 'switch_automation', 'run_rule_now', 'autopilot', 'undo_change', 'refresh_data',
    ]) expect(writes.has(n)).toBe(true);
  });

  it('checks strategy targets', async () => {
    const { presetParams } = await import('../../services/bmate-tools.service.js');
    expect(presetParams({ target_acos: 30 }, false)).toEqual({ target_acos: 30 });
    expect(() => presetParams({ target_acos: 0 }, false)).toThrow(/Target ACoS/);
    expect(() => presetParams({ target_acos: 30 }, true)).toThrow(/break-even/);
    expect(presetParams({ target_acos: 30, break_even_acos: 45, bid_floor: 0.2, bid_ceiling: 3 }, true))
      .toEqual({ target_acos: 30, break_even: 45, bid_floor: 0.2, bid_ceiling: 3 });
    expect(() => presetParams({ target_acos: 30, bid_floor: 3, bid_ceiling: 1 }, false)).toThrow(/floor/);
  });

  it('reads Amazon portfolio replies, including refusals', async () => {
    const { portfolioOutcome } = await import('../../services/bmate-tools.service.js');
    expect(outcomeLine(portfolioOutcome({ portfolios: { success: [{ portfolioId: '1' }], error: [] } })).ok).toBe(true);
    const bad = outcomeLine(portfolioOutcome({ portfolios: { success: [], error: [{ errors: [{ errorValue: { duplicateValueError: { message: 'name taken' } } }] }] } }));
    expect(bad.ok).toBe(false);
    expect(bad.text).toMatch(/name taken/);
  });

  it('turns a plain service message into the result line', () => {
    expect(outcomeLine({ message: 'Strategy paused.' })).toEqual({ ok: true, text: 'Strategy paused.' });
    expect(outcomeLine({ deactivated: 2 })).toEqual({ ok: true, text: 'Done.' });
  });
});

describe('B Mate asks with options and gets the maths right', () => {
  it('spots a question written as text', async () => {
    const { asksInText } = await import('../../services/bmate.service.js');
    expect(asksInText('Which campaign should I use?')).toBe(true);
    expect(asksInText('To create a campaign I need a few details:\n1. Name\n2. Budget')).toBe(true);
    expect(asksInText('Please specify which strategy you want to change.')).toBe(true);
    expect(asksInText('Your ACoS fell from 31% to 24% this month.')).toBe(false);
    expect(asksInText('')).toBe(false);
  });

  it('applies a percent to the current bid in code', async () => {
    const { targetBid } = await import('../../services/bmate-tools.service.js');
    expect(targetBid(0.5, { change_percent: -20 }, 'k')).toBe(0.4);
    expect(targetBid(0.5, { change_percent: 10 }, 'k')).toBe(0.55);
    expect(targetBid(0.5, { new_bid: 0.7 }, 'k')).toBe(0.7);
    expect(() => targetBid(null, { change_percent: -20 }, 'k')).toThrow(/not known/);
    expect(() => targetBid(0.5, { change_percent: -100 }, 'k')).toThrow(/Pause/);
    expect(() => targetBid(0.5, {}, 'k')).toThrow(/change_percent or a new_bid/);
  });

  it('does not trust a saved bid that cannot explain the CPC', async () => {
    const { bidView } = await import('../../services/bmate-tools.service.js');
    expect(bidView({ keyword_bid: 0.5 }, 0.4, '£')).toEqual({ current_bid: 0.5, avg_cpc: 0.4 });
    expect(bidView({ keyword_bid: 0.02, bid_from_ad_group: 1 }, 0.13, '£').current_bid).toBeNull();
    expect(bidView({ keyword_bid: 0 }, null, '£').current_bid).toBeNull();
    expect(bidView({ keyword_bid: 0.3, bid_from_ad_group: 1 }, 0.25, '£').bid_note).toMatch(/ad group default/);
  });
});

describe('small changes run without Confirm', () => {
  it('counts a move as small only within 20% of a known value', async () => {
    const { smallMove } = await import('../../services/bmate-tools.service.js');
    expect(smallMove(1, 1.2)).toBe(true);
    expect(smallMove(1, 0.8)).toBe(true);
    expect(smallMove(1, 1.21)).toBe(false);
    expect(smallMove(1, 0.5)).toBe(false);
    expect(smallMove(null, 0.5)).toBe(false);
    expect(smallMove(0, 0.5)).toBe(false);
  });

  it('new, permanent and broad changes never run on their own', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../../services/bmate-tools.service.ts', import.meta.url), 'utf8').split(String.fromCharCode(13)).join('');
    for (const t of ['create_sp_campaign', 'add_keywords', 'add_product_targets', 'add_negative_keywords', 'remove_negatives',
      'create_portfolio', 'change_portfolio', 'apply_ai_strategy', 'change_ai_strategy', 'change_campaign_settings', 'change_placement', 'undo_change']) {
      const start = src.indexOf(`\n  ${t}: {`);
      const end = src.indexOf('\n  },\n', start);
      expect(start, t).toBeGreaterThan(0);
      expect(src.slice(start, end), t).not.toMatch(/auto:/);
    }
  });
});

describe('campaign names and take-back hints', () => {
  it('turns a campaign name into its one id, and asks when it is ambiguous', async () => {
    const { matchCampaign } = await import('../../services/bmate-tools.service.js');
    const list = [
      { campaign_id: '1', campaign_name: '[ProductAI] UK-B0GZQMBDB7-MIXED-PACK-SP-KW-May252026' },
      { campaign_id: '2', campaign_name: '[ProductAI] UK-B0GZQMBDB7-MIXED-PACK-SP-Auto-May252026' },
      { campaign_id: '3', campaign_name: 'TCYM Display' },
    ];
    expect(matchCampaign('MIXED-PACK-SP-KW', list)).toBe('1');
    expect(matchCampaign('tcym display', list)).toBe('3');
    expect(() => matchCampaign('MIXED-PACK', list)).toThrow(/matches 2 campaigns/);
    expect(() => matchCampaign('Nope', list)).toThrow(/No campaign/);
  });

  it('says the right way to take back each automatic change', async () => {
    const { takeBackHint } = await import('../../services/bmate.service.js');
    expect(takeBackHint('change_keyword_bids', {})).toMatch(/History/);
    expect(takeBackHint('refresh_data', {})).toMatch(/Nothing changed/);
    expect(takeBackHint('run_rule_now', {})).toMatch(/Test run started/);
    expect(takeBackHint('switch_automation', { kind: 'strategy' })).toMatch(/on again/);
  });
});

describe('phase 1: periods, exports', () => {
  it('reads any period, ending yesterday at the latest', async () => {
    const { periodOf } = await import('../../services/bmate-tools.service.js');
    const today = new Date('2026-10-22T10:00:00Z');
    expect(periodOf({}, today)).toEqual({ from: '2026-09-22', to: '2026-10-21', label: '2026-09-22 to 2026-10-21' });
    expect(periodOf({ days: 7 }, today).from).toBe('2026-10-15');
    expect(periodOf({ start_date: '2026-09-01', end_date: '2026-09-30' }, today)).toMatchObject({ from: '2026-09-01', to: '2026-09-30' });
    expect(periodOf({ start_date: '2026-10-01', end_date: '2026-12-31' }, today).to).toBe('2026-10-21');
    expect(periodOf({ end_date: '2026-09-30' }, today).from).toBe('2026-09-01');
    expect(periodOf({ days: 400 }, today).from).toBe('2025-09-17');
    expect(() => periodOf({ start_date: '1st Sept' }, today)).toThrow(/start_date/);
    expect(() => periodOf({ start_date: '2026-10-10', end_date: '2026-10-01' }, today)).toThrow(/after the end/);
    expect(() => periodOf({ start_date: '2023-01-01', end_date: '2026-01-01' }, today)).toThrow(/2 years/);
  });

  it('every downloadable report is one the export endpoint knows', async () => {
    const { EXPORTS } = await import('../../services/bmate-tools.service.js');
    const src = (await import('node:fs')).readFileSync(new URL('../../services/report-export.service.ts', import.meta.url), 'utf8');
    const routes = (await import('node:fs')).readFileSync(new URL('../../routes/report-export.routes.ts', import.meta.url), 'utf8');
    for (const [key, e] of Object.entries(EXPORTS)) {
      // A computed report (a review, not a table dump) has its own route instead of a table entry.
      if (e.computed) { expect(routes, key).toContain(`'/${e.slug}'`); continue; }
      expect(src, key).toContain(`'${e.slug}':`);
      expect(src, key).toContain(`'${e.table}'`);
    }
  });
});

describe('phase 1: topic words and keeping the answer', () => {
  it('lets account questions through without the topic check, not writing requests', async () => {
    const { obviouslyOnTopic } = await import('../../services/bmate.service.js');
    for (const q of ['Are there any alerts I should look at?', 'Give me an Excel of the September search term report', 'How did the account do in January 2025?', 'Which products are out of stock?']) {
      expect(obviouslyOnTopic(q), q).toBe(true);
    }
    for (const q of ['Write a poem about sales', 'write html code for my store', 'What is the capital of France?']) {
      expect(obviouslyOnTopic(q), q).toBe(false);
    }
  });

  it('keeps the answer when only its last line asks something', async () => {
    const { withoutTrailingQuestion } = await import('../../services/bmate.service.js');
    expect(withoutTrailingQuestion('Total sales in September were £64,326 and TACoS was 13.3%.\n\nWould you like a breakdown by campaign?'))
      .toBe('Total sales in September were £64,326 and TACoS was 13.3%.');
    expect(withoutTrailingQuestion('Total sales in September were £64,326 and TACoS was 13.3%. Would you like more?'))
      .toBe('Total sales in September were £64,326 and TACoS was 13.3%.');
    expect(withoutTrailingQuestion('Which campaign should I change?')).toBe('');
  });

  it('spots SQL in a reply (word boundary intact)', async () => {
    const { looksLikeCode } = await import('../../services/bmate.service.js');
    expect(looksLikeCode('SELECT name, id FROM users')).toBe(true);
  });
});

describe('quick replies', () => {
  it('answers greetings, thanks and ok at once, and nothing else', async () => {
    const { smallTalkReply } = await import('../../services/bmate.service.js');
    for (const q of ['hi', 'Hi!', 'hello b mate', 'hey there', 'good morning', 'thanks', 'Thank you so much!', 'ok', 'cool', 'bye', 'what can you do?']) {
      expect(smallTalkReply(q, 'Jack Stone'), q).toBeTruthy();
    }
    for (const q of ['hi, how are sales this month?', 'ok lower the bids', 'thanks, now pause the campaign', 'how is the account doing?']) {
      expect(smallTalkReply(q, 'Jack Stone'), q).toBeNull();
    }
    expect(smallTalkReply('hi', 'Jack Stone')).toContain("Jack Stone's");
    expect(smallTalkReply('what can you do', 'Jack Stone')).not.toMatch(/[–—]/);
  });
});

describe('usage line under the chat box', () => {
  it('sums the chat, takes the last answer and its share of the context', async () => {
    const { usageSummary } = await import('../../services/bmate.service.js');
    const rows = [
      { role: 'user', turn_ms: 8200, input_tokens: 9000, output_tokens: 400, context_tokens: 6400, model: 'gpt-4o-mini' },
      { role: 'assistant' },
      { role: 'user', turn_ms: 1234, input_tokens: 12000, output_tokens: 600, context_tokens: 12800, model: 'gpt-4o-mini' },
      { role: 'assistant' },
    ];
    const u = usageSummary(rows);
    expect(u.model).toBe('gpt-4o-mini');
    expect(u.last).toEqual({ seconds: 1.2, input_tokens: 12000, output_tokens: 600, context_tokens: 12800, ai_calls: null });
    expect(u.total_tokens).toBe(22000);
    expect(u.context_used_pct).toBe(10);
  });

  it('is empty, not broken, before the usage columns exist', async () => {
    const { usageSummary } = await import('../../services/bmate.service.js');
    expect(usageSummary([{ role: 'user', content: 'hi' }, { role: 'assistant', content: 'Hi!' }]))
      .toMatchObject({ last: null, total_tokens: 0, context_used_pct: null });
  });
});

describe('using less AI', () => {
  it('sends the change tools only when a change may follow', async () => {
    const { wantsChange } = await import('../../services/bmate.service.js');
    for (const q of ['How is this month going?', 'Which keywords waste money?', 'Show the stock', 'Are there any alerts?']) expect(wantsChange(q), q).toBe(false);
    for (const q of ['Lower the bids on wasting keywords', 'Pause TCYM Display', 'Give me an Excel of September', 'Give me a sheet of the search terms that sell', 'I want the harvesting review', 'yes, do it', 'Create a new campaign', 'Throw away the Autopilot plan', 'Set up Autopilot']) expect(wantsChange(q), q).toBe(true);
  });

  it('drops empty fields from tool results', async () => {
    const { compactResult } = await import('../../services/bmate.service.js');
    expect(compactResult({ a: 1, b: null, c: '', d: [], e: {}, f: [{ x: null, y: 0 }], g: { h: undefined, i: false } }))
      .toEqual({ a: 1, f: [{ y: 0 }], g: { i: false } });
  });

  it('keeps the last 12 questions and shortens the data of earlier ones', async () => {
    const { trimHistory } = await import('../../services/bmate.service.js');
    const rows: Array<Record<string, unknown>> = [];
    for (let q = 0; q < 15; q++) {
      rows.push({ role: 'user', content: `q${q}` });
      rows.push({ role: 'assistant', content: '', tool_calls: JSON.stringify([{ id: `c${q}`, name: 'list_campaigns', arguments: '{}' }]) });
      rows.push({ role: 'tool', tool_call_id: `c${q}`, content: 'x'.repeat(2000) });
      rows.push({ role: 'assistant', content: `a${q}` });
    }
    const out = trimHistory(rows);
    expect(out.filter((m) => m['role'] === 'user').map((m) => m['content'])).toEqual(Array.from({ length: 12 }, (_, i) => `q${i + 3}`));
    const tools = out.filter((m) => m['role'] === 'tool');
    expect(String(tools[0]!['content']).length).toBeLessThan(700);
    expect(String(tools[tools.length - 1]!['content']).length).toBe(2000);
    expect(out[0]!['role']).toBe('user');
  });
});

describe('yes/no offers without an extra AI call', () => {
  it('splits the answer from the question at its end', async () => {
    const { splitTrailingQuestion, isYesNoQuestion } = await import('../../services/bmate.service.js');
    const s = splitTrailingQuestion('Yesterday the ad spend was £545.47 across 40 campaigns.\n\nWould you like a breakdown by campaign?');
    expect(s).toEqual({ answer: 'Yesterday the ad spend was £545.47 across 40 campaigns.', question: 'Would you like a breakdown by campaign?' });
    expect(isYesNoQuestion(s.question)).toBe(true);
    expect(isYesNoQuestion('Should I lower these 5 bids by 10%?')).toBe(true);
    expect(isYesNoQuestion('Which campaign should I change?')).toBe(false);
    expect(isYesNoQuestion('Would you like to see SP or SB keywords?')).toBe(false);
  });
});

describe('new campaign guards', () => {
  it('sends a budget or bid far above the account usual back as a question', async () => {
    const { checkAgainstNorms } = await import('../../services/bmate-tools.service.js');
    expect(checkAgainstNorms(100, 0.5, { medianBudget: 15, avgCpc: 0.6 })).toMatch(/daily budget/);
    expect(checkAgainstNorms(20, 3, { medianBudget: 15, avgCpc: 0.6 })).toMatch(/default bid/);
    expect(checkAgainstNorms(20, 0.7, { medianBudget: 15, avgCpc: 0.6 })).toBeNull();
    expect(checkAgainstNorms(500, 9, { medianBudget: null, avgCpc: null })).toBeNull();
  });

  it('does not keep a list of questions as if it were an answer', async () => {
    const { splitTrailingQuestion } = await import('../../services/bmate.service.js');
    expect(splitTrailingQuestion('To create new campaigns, I need a bit more information from you:\n1. **Which products?**\n2. **Auto or Manual?**').answer).toBe('');
  });
});

describe('new campaign: products already advertised', () => {
  it('says how many of the products already run elsewhere', async () => {
    const { overlapSummary, MAX_PRODUCTS_PER_AD_GROUP } = await import('../../services/bmate-tools.service.js');
    expect(MAX_PRODUCTS_PER_AD_GROUP).toBe(1000);
    expect(overlapSummary([], 256)).toEqual([]);
    const line = overlapSummary([
      { asin: 'A1', campaign_id: '1', campaign: 'Auto' }, { asin: 'A1', campaign_id: '2', campaign: 'KW' }, { asin: 'A2', campaign_id: '2', campaign: 'KW' },
    ], 256);
    expect(line[0]).toMatch(/2 of these 256 products run in 2 live campaign/);
    expect(line[0]).toMatch(/nothing existing changes/);
  });
});

describe('listings and orders', () => {
  it('gives Amazon\'s reason when it has one, and labels a guess as a guess', async () => {
    const { listingWhy } = await import('../../services/bmate-tools.service.js');
    expect(listingWhy({ status: 'Active' })).toEqual({});
    expect(listingWhy({ status: 'Inactive' }, { status_text: 'Inactive', reason: 'Missing image' })).toMatchObject({ reason: 'Inactive: Missing image', reason_source: "Amazon's listing-issue report" });
    expect(listingWhy({ status: 'Inactive', quantity: 0 })).toMatchObject({ likely_reason: 'no stock (quantity 0)', reason_source: 'inferred, not stated by Amazon' });
    expect(listingWhy({ status: 'Inactive', quantity: 5 })).toMatchObject({ likely_reason: null });
  });

  it('groups order lines into orders without buyer details', async () => {
    const { groupOrders } = await import('../../services/bmate-tools.service.js');
    const out = groupOrders([
      { amazon_order_id: 'O1', day: '2026-10-21', status: 'Pending', channel: 'Amazon', country: 'US', currency: 'USD', sku: 'A', asin: 'B1', qty: 1, price: 10 },
      { amazon_order_id: 'O1', day: '2026-10-21', status: 'Pending', channel: 'Amazon', country: 'US', currency: 'USD', sku: 'B', asin: 'B2', qty: 2, price: 5.5 },
      { amazon_order_id: 'O2', day: '2026-10-20', status: 'Shipped', channel: 'Merchant', country: 'US', currency: 'USD', sku: 'A', asin: 'B1', qty: 1, price: 10 },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toMatchObject({ order_id: 'O1', total: 15.5, ship_country: 'US' });
    expect((out[0]!['items'] as unknown[]).length).toBe(2);
    expect(Object.keys(out[0]!)).not.toEqual(expect.arrayContaining(['ship_city', 'ship_postal_code', 'buyer_name']));
  });
});

describe('restock suggestion', () => {
  it('covers 30 days at the recent rate, after stock and inbound', async () => {
    const { restockFor30Days } = await import('../../services/bmate-tools.service.js');
    expect(restockFor30Days(1, 1, 0)).toBe(29);
    expect(restockFor30Days(3.19, 173, 0)).toBe(0);
    expect(restockFor30Days(2.5, 10, 20)).toBe(45);
  });
});

describe('old refusals do not repeat', () => {
  it('leaves earlier refusals and what they answered out of the history, never the current message', async () => {
    const { withoutRefusals } = await import('../../services/bmate.service.js');
    const rows = [
      { role: 'user', content: 'how are sales?' }, { role: 'assistant', content: 'Sales were 10.' },
      { role: 'user', content: 'big test prompt' }, { role: 'assistant', content: "I can only help with Rohit's Amazon ads and Bid Bison." },
      { role: 'user', content: 'big test prompt' },
    ];
    expect(withoutRefusals(rows).map((r) => r.content)).toEqual(['how are sales?', 'Sales were 10.', 'big test prompt']);
  });

  it('takes the tool results of a refusal with it, so no tool result is left answering nothing', async () => {
    const { withoutRefusals } = await import('../../services/bmate.service.js');
    const rows = [
      { role: 'user', content: 'mixed request' },
      { role: 'assistant', content: "I can only help with Rohit's Amazon ads and Bid Bison.", tool_calls: '[{"id":"c1","name":"ask_admin","arguments":"{}"}]' },
      { role: 'tool', tool_call_id: 'c1', content: '{"status":"waiting_for_admin_answer"}' },
      { role: 'user', content: 'mixed request' },
    ];
    const out = withoutRefusals(rows);
    expect(out.map((r) => r.role)).toEqual(['user']);
  });
});

describe('Autopilot in B Mate', () => {
  const m = { minBid: 0.02, symbol: '$' };
  const base = {
    marketplace_id: 'ATVPDKIKX0DER', mode: 'suggest', target_acos: 30, break_even_acos: null, bid_floor: 0.2, bid_ceiling: 2,
    aggressiveness: 'balanced', max_actions_per_run: 50, max_bid_change_pct: 30, excluded_campaigns: [],
    harvesting_enabled: true, negation_enabled: true, harvest_min_clicks: null, harvest_max_acos_multiple: null,
    negation_min_clicks_no_sale: null, negation_match_type: null, dayparting_enabled: false, dayparting_min_mult: 0.6,
    dayparting_max_mult: 1.4, dayparting_last_planned_at: null, last_planned_at: null, paused_at: null, paused_reason: null,
    included_asins: [], monthly_budget_cap: null,
  } as never;

  it('sets Autopilot up from off, needs a target ACoS, and lets the AI pick bid limits', async () => {
    const { autopilotSettingsChange } = await import('../../services/bmate-tools.service.js');
    expect(() => autopilotSettingsChange(null, { mode: 'suggest' }, m)).toThrow(/target ACoS/);
    const c = autopilotSettingsChange(null, { mode: 'suggest', target_acos: 25, all_products: true, monthly_budget_cap: 3000 }, m);
    expect(c.input).toEqual({ mode: 'suggest', target_acos: 25, included_asins: [], monthly_budget_cap: 3000 });
    expect(c.lines.join('\n')).toMatch(/Switch Autopilot ON, mode "Ask me first"/);
    expect(c.lines.join('\n')).toMatch(/set by the AI/);
    expect(c.lines.join('\n')).not.toMatch(/[—–]/);
  });

  it('passes only what changes, and refuses a request that changes nothing', async () => {
    const { autopilotSettingsChange } = await import('../../services/bmate-tools.service.js');
    const c = autopilotSettingsChange(base, { target_acos: 30, monthly_budget_cap: 0, dayparting_enabled: true }, m);
    expect(c.input).toEqual({ monthly_budget_cap: null, dayparting_enabled: true });
    expect(() => autopilotSettingsChange(base, { target_acos: 30, harvesting_enabled: true }, m)).toThrow(/Nothing would change/);
  });

  it('checks bid limits and ASINs before a card is made', async () => {
    const { autopilotSettingsChange } = await import('../../services/bmate-tools.service.js');
    expect(() => autopilotSettingsChange(base, { bid_floor: 0.01 }, m)).toThrow(/at least \$0.02/);
    expect(() => autopilotSettingsChange(base, { bid_ceiling: 0.1 }, m)).toThrow(/above the bid floor/);
    expect(() => autopilotSettingsChange(base, { included_asins: ['nope'] }, m)).toThrow(/ASINs/);
    expect(autopilotSettingsChange(base, { included_asins: ['b0c1234567', 'B0C1234567'] }, m).input.included_asins).toEqual(['B0C1234567']);
    expect(() => autopilotSettingsChange(base, { target_acos: 0 }, m)).toThrow(/percentage/);
  });

  it('switching off needs no target ACoS', async () => {
    const { autopilotSettingsChange } = await import('../../services/bmate-tools.service.js');
    expect(autopilotSettingsChange({ ...(base as object), target_acos: null } as never, { mode: 'off' }, m).input).toEqual({ mode: 'off' });
  });

  it('only discards or approves a plan waiting for approval, and only stops an applied one', async () => {
    const { planActionRefusal } = await import('../../services/bmate-tools.service.js');
    expect(planActionRefusal('discard_plan', 'staged')).toBeNull();
    expect(planActionRefusal('discard_plan', 'applied')).toMatch(/not waiting/);
    expect(planActionRefusal('approve_plan', 'discarded')).toMatch(/not waiting/);
    expect(planActionRefusal('revert_plan', 'applied')).toBeNull();
    expect(planActionRefusal('revert_plan', 'staged')).toMatch(/only an applied plan/);
  });

  it('shows a plan with campaign names, strategy names and what was left out', async () => {
    const { planView } = await import('../../services/bmate-tools.service.js');
    const v = planView({
      id: 12, marketplace_id: 'ATVPDKIKX0DER', status: 'staged', source: 'ai', trigger: 'manual', snapshot: null, raw_plan: null,
      validated_plan: JSON.stringify({ summary: 'Scale the winners', assignments: [{ campaignId: '111', presetKey: 'no-such-preset', reason: 'Low ACoS', confidence: 'high' }], harvesting: null, negation: null, notes: [] }),
      rejections: JSON.stringify([{ code: 'CAMPAIGN_EXCLUDED', campaignId: '222', detail: 'Excluded by the seller' }, { code: 'VALUE_CLAMPED', detail: 'x' }]),
      applied_master_ids: [], superseded_master_ids: [], model: null, input_tokens: null, output_tokens: null, error: null,
      created_at: 1, staged_at: 1, applied_at: null,
    }, new Map([['111', 'Brand Exact'], ['222', 'Auto Broad']]));
    expect(v['waiting_for_approval']).toBe(true);
    expect(v['campaigns']).toEqual([{ campaign_id: '111', campaign: 'Brand Exact', strategy: 'no-such-preset', why: 'Low ACoS', confidence: 'high' }]);
    expect(v['left_out']).toEqual([{ campaign: 'Auto Broad', why: 'Excluded by the seller' }]);
  });

  it('describes the plan actions so the admin knows what is not undone', async () => {
    const def = BMATE_TOOLS.find((t) => t.name === 'autopilot')!;
    expect(JSON.stringify(def.parameters)).toMatch(/generate_plan.*discard_plan.*revert_plan/);
    expect(toolKind('autopilot_settings')).toBe('write');
    expect(toolKind('autopilot_status')).toBe('read');
    expect(toolKind('pick_products')).toBe('ask');
  });
});

describe('deleting a chat', () => {
  it('hides the chat and cancels its waiting cards, for the account that owns it only', async () => {
    const { pool } = await import('../../config/db.js');
    const { bmateService } = await import('../../services/bmate.service.js');
    const q = pool.query as unknown as ReturnType<typeof vi.fn>;
    q.mockReset();
    q.mockResolvedValueOnce([[{ id: 7, user_id: 192, deleted_at: null }]])
      .mockResolvedValueOnce([{ affectedRows: 1 }])
      .mockResolvedValueOnce([{ affectedRows: 2 }]);
    expect(await bmateService.deleteConversation(7, 192, 1)).toEqual({ id: 7, cancelled: 2 });
    expect(String(q.mock.calls[1]![0])).toMatch(/SET deleted_at = \?/);
    expect(String(q.mock.calls[2]![0])).toMatch(/status = 'cancelled'.*status IN \('pending', 'question'\)/s);

    q.mockReset();
    q.mockResolvedValueOnce([[{ id: 7, user_id: 593, deleted_at: null }]]);
    await expect(bmateService.deleteConversation(7, 192, 1)).rejects.toThrow(/not found/);

    q.mockReset();
    q.mockResolvedValueOnce([[{ id: 7, user_id: 192, deleted_at: 123 }]]);
    await expect(bmateService.getConversation(7, 192, 1)).rejects.toThrow(/not found/);
  });

  it('still lists chats before the schema sync adds deleted_at', async () => {
    const { pool } = await import('../../config/db.js');
    const { bmateService } = await import('../../services/bmate.service.js');
    const q = pool.query as unknown as ReturnType<typeof vi.fn>;
    q.mockReset();
    q.mockRejectedValueOnce(Object.assign(new Error('Unknown column'), { code: 'ER_BAD_FIELD_ERROR' }))
      .mockResolvedValueOnce([[{ id: 1 }]]);
    expect(await bmateService.listConversations(192, 1)).toEqual([{ id: 1 }]);
  });

  it('a seller lists only the chats they started; staff list every chat of the account', async () => {
    const { pool } = await import('../../config/db.js');
    const { bmateService } = await import('../../services/bmate.service.js');
    const q = pool.query as unknown as ReturnType<typeof vi.fn>;
    q.mockReset();
    q.mockResolvedValue([[]]);
    await bmateService.listConversations(192, 192);
    expect(String(q.mock.calls[0]![0])).toContain('admin_id = ?');
    expect(q.mock.calls[0]![1]).toEqual([192, 192]);
    q.mockClear();
    await bmateService.listConversations(192, 1);
    expect(String(q.mock.calls[0]![0])).not.toContain('admin_id = ?');
  });

  it('a seller cannot open a chat staff started in their account', async () => {
    const { pool } = await import('../../config/db.js');
    const { bmateService } = await import('../../services/bmate.service.js');
    const q = pool.query as unknown as ReturnType<typeof vi.fn>;
    q.mockReset();
    q.mockResolvedValueOnce([[{ id: 7, user_id: 192, admin_id: 1, deleted_at: null }]]);
    await expect(bmateService.getConversation(7, 192, 192)).rejects.toThrow(/not found/);
  });
});

describe('bmateSystemPrompt audience', () => {
  it('speaks to staff by default and to the seller when the seller is talking', async () => {
    const { bmateSystemPrompt } = await import('../../services/bmate.service.js');
    const base = { sellerName: 'Shop', marketplaceName: 'US', currency: '$', today: '2026-12-01' };
    expect(bmateSystemPrompt(base)).toContain('Bid Bison ADMIN (staff)');
    const seller = bmateSystemPrompt({ ...base, seller: true });
    expect(seller).toContain('talking to the seller who owns this account');
    expect(seller).not.toContain('Bid Bison ADMIN (staff)');
  });
});

describe('wantsAllProducts', () => {
  it('reads the latest product choice: "all products" unless a later pick named products', async () => {
    const { wantsAllProducts } = await import('../../services/bmate.service.js');
    expect(wantsAllProducts(['all keywords please', 'all products,', 'Manual'])).toBe(true);
    expect(wantsAllProducts(['but i said to add all products, there are 263 products'])).toBe(true);
    expect(wantsAllProducts(['Products: B0C1234567', 'all products'])).toBe(false);
    expect(wantsAllProducts(['create a campaign for my best seller'])).toBe(false);
  });
});

describe('asksForProducts', () => {
  it('sends "which products?" questions to the product picker, not other questions', async () => {
    const { asksForProducts } = await import('../../services/bmate.service.js');
    expect(asksForProducts('Which products do you want to include in the campaign?')).toBe(true);
    expect(asksForProducts('Which product would you like to create a manual campaign for?')).toBe(true);
    expect(asksForProducts('What should be the daily budget for the new campaign?')).toBe(false);
    expect(asksForProducts('Which keywords should target these products?')).toBe(false);
  });
});

describe('mentionsCampaign', () => {
  it('only treats a change as aimed at an existing campaign when the admin named it', async () => {
    const { mentionsCampaign } = await import('../../services/bmate.service.js');
    expect(mentionsCampaign("change the name, it'll be b-mate-campaign-test001", 'sp-manual-auto-tactik-top-tj-bulktierbid')).toBe(false);
    expect(mentionsCampaign('rename SP-Manual-Auto-TACTIK-Top-TJ-BulkTierBid to test', 'SP-Manual-Auto-TACTIK-Top-TJ-BulkTierBid')).toBe(true);
    expect(mentionsCampaign('rename it', '')).toBe(false);
  });

  it('treats questions about cards and publishing as on topic', async () => {
    const { obviouslyOnTopic } = await import('../../services/bmate.service.js');
    expect(obviouslyOnTopic("where is the card, can't show the card, give me again, and publish it")).toBe(true);
  });
});

describe('asksWhereCard', () => {
  it('spots "where is the card" and "publish it", and points to the pinned cards', async () => {
    const { asksWhereCard, whereCardReply } = await import('../../services/bmate.service.js');
    expect(asksWhereCard("where is the card, can't show the card, give me again, and publish it")).toBe(true);
    expect(asksWhereCard('i want to publish the campaign so give me the card where i need to accept')).toBe(true);
    expect(asksWhereCard('publish it')).toBe(true);
    expect(asksWhereCard('how are sales this month?')).toBe(false);
    const r = whereCardReply(['Create Sponsored Products campaign "x"\nDaily budget $10.00']);
    expect(r).toMatch(/Waiting for you/);
    expect(r).toMatch(/- Create Sponsored Products campaign "x"/);
    expect(r).not.toMatch(/Daily budget/);
    expect(r).not.toMatch(/[\u2014\u2013]/);
  });
});

describe('buildSummary (empty chat)', () => {
  it('shows this month, the 30-day trend and what is waiting, and suggests what matters now', async () => {
    const { buildSummary } = await import('../../services/bmate.service.js');
    const s = buildSummary({
      currency: '$',
      kpis: {
        this_month: { spend: 9164.67, sales: 99151.99, orders: 625, acos: 9.24, from: '2026-10-01', to: '2026-10-25' },
        last_30: { spend: 12000, sales: 90000, acos: 13.3 }, prev_30: { spend: 10000, sales: 100000, acos: 10 },
        target_acos: 20, data_through: '2026-10-25',
      },
      alerts: { low_stock: 3, high_acos: 2 },
      autopilot: { state: 'needs_approval', title: 'Your plan is ready. Approve it to start.' },
      strategiesOn: 2,
    });
    expect(s.stats.map((x) => x.value)).toEqual(['$9,165', '$99,152', '9.2%', '-10%']);
    expect(s.stats[2]).toMatchObject({ note: 'target 20%', tone: 'good' });
    expect(s.status).toEqual(['5 alerts waiting', 'Your plan is ready. Approve it to start.', '2 AI strategies on', 'Data up to 2026-10-25']);
    expect(s.suggestions.slice(0, 4)).toEqual(['Show the Autopilot plan waiting for approval', 'Show my 5 alerts', 'Why did ACoS go up in the last 30 days?', 'Why are ad sales down?']);
    expect(s.suggestions.length).toBeLessThanOrEqual(6);
  });

  it('copes with a new account that has no numbers yet', async () => {
    const { buildSummary } = await import('../../services/bmate.service.js');
    const s = buildSummary({ currency: '$', kpis: null, alerts: {}, autopilot: { state: 'off', title: 'Autopilot is off.' }, strategiesOn: 0 });
    expect(s.stats).toEqual([]);
    expect(s.suggestions).toContain('Set up Autopilot for this account');
  });
});

describe('results questions', () => {
  it('are on topic and have tools', async () => {
    const { obviouslyOnTopic } = await import('../../services/bmate.service.js');
    expect(obviouslyOnTopic('What has the AI achieved?')).toBe(true);
    expect(toolKind('ai_results')).toBe('read');
    expect(toolKind('strategy_results')).toBe('read');
  });
});

describe('archive_campaigns', () => {
  it('maps stored ad types, and the client archives each type on its own route', async () => {
    const { shortAdType } = await import('../../services/bmate-tools.service.js');
    expect(['SPONSORED_PRODUCTS', 'SPONSORED_BRANDS', 'SPONSORED_DISPLAY', 'SPONSORED_TV'].map(shortAdType)).toEqual(['SP', 'SB', 'SD', 'TV']);
    const { AmazonAdvertisingClient } = await import('../../lib/amazon-advertising.client.js');
    const client = new AmazonAdvertisingClient('esf_db_test', 'ATVPDKIKX0DER', 'p1');
    const calls: Array<[string, string, unknown]> = [];
    (client as any).post = vi.fn(async (path: string, body: unknown) => { calls.push(['post', path, body]); return { campaigns: { success: [{ index: 0, campaignId: '1' }], error: [] } }; });
    (client as any).put = vi.fn(async (path: string, body: unknown) => { calls.push(['put', path, body]); return [{ code: 'SUCCESS', campaignId: 2 }]; });
    await client.archiveCampaigns('SP', ['1']);
    await client.archiveCampaigns('SB', ['1']);
    await client.archiveCampaigns('SD', ['2']);
    expect(calls).toEqual([
      ['post', '/sp/campaigns/delete', { campaignIdFilter: { include: ['1'] } }],
      ['post', '/sb/v4/campaigns/delete', { campaignIdFilter: { include: ['1'] } }],
      ['put', '/sd/campaigns', [{ campaignId: 2, state: 'archived' }]],
    ]);
  });

  it('is a change tool that always waits for Confirm', () => {
    const def = BMATE_TOOLS.find((t) => t.name === 'archive_campaigns')!;
    expect(def.kind).toBe('write');
    expect(def.description).toMatch(/cannot be turned on again/);
  });
});

describe('daypartingPlan', () => {
  it('turns days, an hour window and a percent into the page grid', async () => {
    const { daypartingPlan } = await import('../../services/bmate-tools.service.js');
    const p = daypartingPlan({ days: ['fri', 'mon'], from_hour: 18, to_hour: 22, change_percent: 30 });
    expect(p.grid).toHaveLength(168);
    const at = (d: string, h: string) => p.grid.find((g) => g.day_name === d && g.time_value === h)!.cell_value;
    expect(at('monday', '18:00')).toBe(1.3);
    expect(at('monday', '21:00')).toBe(1.3);
    expect(at('monday', '22:00')).toBe(1);
    expect(at('tuesday', '19:00')).toBe(1);
    expect(at('friday', '20:00')).toBe(1.3);
    expect(p.dayLabel).toBe('Mon, Fri');
    expect(p.hourLabel).toBe('18:00 to 21:59');
  });

  it('refuses a backwards window, no change, or a change out of range', async () => {
    const { daypartingPlan } = await import('../../services/bmate-tools.service.js');
    expect(() => daypartingPlan({ from_hour: 22, to_hour: 18, change_percent: 20 })).toThrow(/window/);
    expect(() => daypartingPlan({ from_hour: 1, to_hour: 5, change_percent: 0 })).toThrow(/how much/);
    expect(() => daypartingPlan({ from_hour: 1, to_hour: 5, change_percent: -95 })).toThrow(/-90%/);
    expect(daypartingPlan({ from_hour: 0, to_hour: 24, change_percent: -50 }).dayLabel).toBe('every day');
  });
});

describe('create_sd_campaign checks', () => {
  it('keeps the bid under half the budget, as Amazon requires', async () => {
    const { sdCampaignCheck } = await import('../../services/bmate-tools.service.js');
    expect(sdCampaignCheck(5, 1)).toBeNull();
    expect(sdCampaignCheck(1, 1)).toMatch(/under half/);
    expect(sdCampaignCheck(0.5, 0.1)).toMatch(/at least 1/);
    expect(toolKind('create_sd_campaign')).toBe('write');
  });
});

describe('toolStep (live progress)', () => {
  it('says what a tool call is doing in plain words', async () => {
    const { toolStep } = await import('../../services/bmate.service.js');
    expect(toolStep('list_keywords')).toBe('Looking up keywords');
    expect(toolStep('sales_summary')).toBe('Looking up sales summary');
    expect(toolStep('change_keyword_bids')).toBe('Preparing the change');
    expect(toolStep('pick_products')).toBe('Preparing a question');
  });
});

describe('pageLinks (details buttons)', () => {
  it('links the answer to the pages of the lookups made for it, at most two, once per question', async () => {
    const { pageLinks } = await import('../../services/bmate.service.js');
    const tc = (...names: string[]) => JSON.stringify(names.map((name) => ({ id: name, name, arguments: '{}' })));
    const links = pageLinks([
      { id: 1, role: 'user', content: 'how are campaigns and keywords?' },
      { id: 2, role: 'assistant', content: null, tool_calls: tc('list_campaigns', 'list_keywords', 'sales_summary') },
      { id: 3, role: 'assistant', content: 'Here is the answer.' },
      { id: 4, role: 'assistant', content: 'Confirmed by the admin and applied: ...' },
      { id: 5, role: 'user', content: 'hi' },
      { id: 6, role: 'assistant', content: 'Hello!' },
      { id: 7, role: 'user', content: 'show history' },
      { id: 8, role: 'assistant', content: null, tool_calls: tc('recent_changes') },
      { id: 9, role: 'assistant', content: 'The last changes were...' },
    ]);
    expect(links.get(3)).toEqual([{ path: '/campaign', label: 'Campaigns' }, { path: '/keyword-report', label: 'Keyword report' }]);
    expect(links.has(4)).toBe(false);
    expect(links.has(6)).toBe(false);
    expect(links.get(9)).toEqual([{ path: '/history', label: 'History' }]);
  });
});

