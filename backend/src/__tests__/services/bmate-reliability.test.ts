/**
 * B Mate failure paths, with Claude, Amazon and the database mocked:
 *  - the chat loop runs dependent tool calls in steps, stops at its step limit, and runs
 *    NOTHING from a reply cut off at max_tokens;
 *  - history repair for tool calls whose result was never stored;
 *  - Confirm: one run only, expiry, and an uncertain change is never run again;
 *  - runAction: an Amazon answer that may or may not have applied is `uncertain`;
 *  - stale `running` changes are recovered as `uncertain`, without re-running them;
 *  - B Mate changes reach History as source `bmate`.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db = {
  messages: [] as Row[],
  actions: new Map<number, Row>(),
  nextId: 1,
  queries: [] as string[],
};

const query = vi.fn(async (sql: string, params: unknown[] = []) => {
  db.queries.push(sql);
  if (sql.startsWith('INSERT INTO bmate_conversations')) return [{ insertId: 1 }];
  if (sql.startsWith('INSERT INTO bmate_messages')) {
    const id = db.nextId++;
    db.messages.push({ id, conversation_id: params[0], role: params[1], content: params[2], tool_calls: params[3], tool_call_id: params[4] });
    return [{ insertId: id }];
  }
  if (sql.includes('FROM (SELECT * FROM bmate_messages')) return [db.messages.map((m) => ({ ...m }))];
  if (sql.startsWith('INSERT INTO bmate_actions')) {
    const id = 100 + db.actions.size;
    db.actions.set(id, { id, tool: params[4], status: params[7] ?? 'question' });
    return [{ insertId: id }];
  }
  if (sql.startsWith('SELECT * FROM bmate_actions WHERE id = ?')) return [[db.actions.get(Number(params[0]))].filter(Boolean)];
  if (sql.startsWith(`UPDATE bmate_actions SET status = ?, decided_at = ? WHERE id = ? AND status = 'pending'`)) {
    const a = db.actions.get(Number(params[2]));
    if (!a || a['status'] !== 'pending') return [{ affectedRows: 0 }];
    a['status'] = params[0];
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('UPDATE bmate_actions SET status = ?, result = ? WHERE id = ?')) {
    const a = db.actions.get(Number(params[2]));
    if (a) { a['status'] = params[0]; a['result'] = params[1]; }
    return [{ affectedRows: a ? 1 : 0 }];
  }
  if (sql.startsWith(`SELECT id, conversation_id, tool FROM bmate_actions WHERE status = 'running'`)) {
    return [[...db.actions.values()].filter((a) => a['status'] === 'running' && Number(a['decided_at'] ?? 0) < Number(params[0]))];
  }
  if (sql.startsWith(`UPDATE bmate_actions SET status = 'uncertain'`)) {
    const a = db.actions.get(Number(params[1]));
    if (!a || a['status'] !== 'running' || Number(a['decided_at'] ?? 0) >= Number(params[2])) return [{ affectedRows: 0 }];
    a['status'] = 'uncertain';
    return [{ affectedRows: 1 }];
  }
  if (sql.startsWith('SELECT') || sql.startsWith('(SELECT')) return [[]];
  return [{ affectedRows: 0, insertId: 0 }];
});

vi.mock('../../config/db.js', () => ({ pool: { query: (sql: string, p?: unknown[]) => query(sql, p) } }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query: vi.fn(async () => [[]]) })) }));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ db_name: 'esf_db_test', user_type: 3, seller_name: 'Test Seller' })) },
}));

const chatWithTools = vi.fn();
vi.mock('../../lib/ai-provider.js', () => ({
  aiProvider: { isEnabled: () => true, chatWithTools: (...a: unknown[]) => chatWithTools(...a), complete: vi.fn(async () => ({ content: '{"on_topic":true}' })) },
}));

const listCampaigns = vi.fn(async (_ctx: unknown, a: Row) => ({ campaigns: [{ campaign_id: '1', name: `C ${String(a['name_contains'] ?? '')}` }] }));
const execute = vi.fn();
const prepare = vi.fn(async () => ({ summary: 'Change 1 bid', args: { updates: [{ keyword_id: 'k1', bid: 0.5 }] } }));
const verifyOnAmazon = vi.fn(async () => ({ text: 'Checked on Amazon: all 1 now show the new bid.', allShown: true, verdict: 'verified' }));
vi.mock('../../services/bmate-tools.service.js', async (orig) => {
  const real = await orig<typeof import('../../services/bmate-tools.service.js')>();
  return {
    ...real,
    bmateReadTools: {
      ...real.bmateReadTools,
      list_campaigns: (ctx: unknown, a: Row) => listCampaigns(ctx, a),
      start_performance_analysis: async (ctx: { onTaskStarted?: (t: number, u: number) => void }) => { ctx.onTaskStarted?.(77, 192); return { status: 'starting', task_id: 77 }; },
    },
    bmateWriteTools: { ...real.bmateWriteTools, change_keyword_bids: { prepare: () => prepare(), execute: (...a: unknown[]) => execute(...a) } },
    verifyOnAmazon: (...a: unknown[]) => verifyOnAmazon(...(a as [])),
  };
});

const svc = await import('../../services/bmate.service.js');
const { bmateTaskService } = await import('../../services/bmate-task.service.js');
// Spies are made inside each test: the vitest config restores mocks between tests.
const { AmazonAdsError } = await import('../../utils/amazon-retry.util.js');
const { withChangeSource, attributed } = await import('../../services/change-event.service.js');

const reply = (o: { content?: string; calls?: Array<{ name: string; args?: Row }>; stop?: string }) => ({
  content: o.content ?? '',
  toolCalls: (o.calls ?? []).map((c, i) => ({ id: `t${Math.random().toString(36).slice(2)}${i}`, name: c.name, arguments: JSON.stringify(c.args ?? {}) })),
  model: 'claude-sonnet-5-5', usage: { inputTokens: 10, outputTokens: 5 }, stopReason: o.stop ?? 'end_turn',
});

beforeEach(() => {
  db.messages = []; db.actions = new Map(); db.nextId = 1; db.queries = [];
  chatWithTools.mockReset(); listCampaigns.mockClear(); execute.mockReset(); prepare.mockClear(); verifyOnAmazon.mockClear();
});

const send = (message: string) => svc.bmateService.chat(7, { conversation_id: null, user_id: 192, marketplace_id: 'ATVPDKIKX0DER', message });

describe('chat loop', () => {
  it('runs a lookup, gives Claude the result, and stores the final answer', async () => {
    chatWithTools
      .mockResolvedValueOnce(reply({ calls: [{ name: 'list_campaigns' }] }))
      .mockResolvedValueOnce(reply({ content: 'You have 1 campaign.' }));
    await send('How many campaigns do I have?');
    expect(listCampaigns).toHaveBeenCalledTimes(1);
    expect(chatWithTools).toHaveBeenCalledTimes(2);
    const second = chatWithTools.mock.calls[1]![0] as Row[];
    expect(second.some((m) => m['role'] === 'tool' && String(m['content']).includes('campaign_id'))).toBe(true);
    expect(db.messages.at(-1)).toMatchObject({ role: 'assistant', content: 'You have 1 campaign.' });
  });

  it('stops at the step limit and says so instead of leaving the admin with nothing', async () => {
    let n = 0;
    chatWithTools.mockImplementation(async () => reply({ calls: [{ name: 'list_campaigns', args: { name_contains: `x${n++}` } }] }));
    await send('Show my campaigns one by one');
    expect(chatWithTools).toHaveBeenCalledTimes(8);
    expect(String(db.messages.at(-1)!['content'])).toMatch(/could not finish that in one go/);
  });

  it('runs nothing from a reply cut off at max_tokens, not even a change', async () => {
    chatWithTools.mockResolvedValueOnce(reply({ content: 'Lowering bids on', calls: [{ name: 'change_keyword_bids', args: { updates: [{ keyword_id: 'k1', change_percent: -10 }] } }], stop: 'max_tokens' }));
    await send('Lower the bid of keyword k1 by 10%');
    expect(prepare).not.toHaveBeenCalled();
    expect(execute).not.toHaveBeenCalled();
    expect(db.actions.size).toBe(0);
    const last = db.messages.at(-1)!;
    expect(last['tool_calls']).toBeNull();
    expect(String(last['content'])).toMatch(/cut off/);
    expect(chatWithTools).toHaveBeenCalledTimes(1);
  });
});

describe('truncationGuard', () => {
  it('keeps a complete reply as it is', () => {
    const r = reply({ content: 'ok', calls: [{ name: 'list_campaigns' }] });
    expect(svc.truncationGuard(r)).toMatchObject({ truncated: false, toolCalls: r.toolCalls });
  });
  it('a cut-off text answer is kept and marked', () => {
    expect(svc.truncationGuard(reply({ content: 'Half an ans', stop: 'max_tokens' })).content).toMatch(/^Half an ans\n\n\(This answer was cut off/);
  });
});

describe('history repair', () => {
  it('drops a tool call whose result was never stored, keeps its text and answered calls', () => {
    const rows = [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: 'Looking.', tool_calls: JSON.stringify([{ id: 'a', name: 'list_campaigns', arguments: '{}' }, { id: 'b', name: 'list_keywords', arguments: '{}' }]) },
      { role: 'tool', tool_call_id: 'a', content: '{}' },
      { role: 'user', content: 'again' },
    ];
    const out = svc.trimHistory(rows);
    const asst = out.find((m) => m['role'] === 'assistant')!;
    expect((asst['tool_calls'] as Array<{ id: string }>).map((c) => c.id)).toEqual(['a']);
    expect(out.filter((m) => m['role'] === 'tool')).toHaveLength(1);
  });
  it('drops an empty assistant turn whose only call has no result', () => {
    const rows = [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: '', tool_calls: JSON.stringify([{ id: 'x', name: 'list_campaigns', arguments: '{}' }]) },
      { role: 'user', content: 'again' },
    ];
    expect(svc.trimHistory(rows).map((m) => m['role'])).toEqual(['user', 'user']);
  });
  it('leaves a complete history untouched', () => {
    const rows = [
      { role: 'user', content: 'q' },
      { role: 'assistant', content: '', tool_calls: JSON.stringify([{ id: 'x', name: 'list_campaigns', arguments: '{}' }]) },
      { role: 'tool', tool_call_id: 'x', content: '{}' },
      { role: 'assistant', content: 'done' },
    ];
    expect(svc.trimHistory(rows)).toHaveLength(4);
  });
});

describe('confirm (decide) and runAction', () => {
  const card = (status: string, extra: Row = {}) => {
    db.actions.set(5, { id: 5, conversation_id: 1, user_id: 192, marketplace_id: 'ATVPDKIKX0DER', tool: 'change_keyword_bids', args: JSON.stringify({ updates: [{ keyword_id: 'k1', bid: 0.5 }] }), summary: 'Change 1 bid', status, created_at: Math.floor(Date.now() / 1000), ...extra });
  };

  it('runs a confirmed change once, verifies it, and refuses a second click', async () => {
    card('pending');
    execute.mockResolvedValue({ affected_count: 1, failed_count: 0, actions: [{ entity_id: 'k1', status: 'success', new_value: 0.5 }] });
    const out = await svc.bmateService.decide(7, 192, 5, true);
    expect(out.status).toBe('done');
    expect(out.text).toMatch(/Checked on Amazon/);
    expect(execute).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(db.actions.get(5)!['result']))).toMatchObject({ verification: 'verified' });
    await expect(svc.bmateService.decide(7, 192, 5, true)).rejects.toThrow(/already done/);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('does not run a card of another account', async () => {
    card('pending');
    await expect(svc.bmateService.decide(7, 999, 5, true)).rejects.toThrow(/not found/);
    expect(execute).not.toHaveBeenCalled();
  });

  it('expires an hour-old card without running it', async () => {
    card('pending', { created_at: Math.floor(Date.now() / 1000) - 3700 });
    await expect(svc.bmateService.decide(7, 192, 5, true)).rejects.toThrow(/over an hour old/);
    expect(execute).not.toHaveBeenCalled();
  });

  it('an ambiguous Amazon error makes the change uncertain, and it is never run again', async () => {
    card('pending');
    execute.mockRejectedValue(new AmazonAdsError('Amazon Ads API 503: x', 503, true));
    const out = await svc.bmateService.decide(7, 192, 5, true);
    expect(out.status).toBe('uncertain');
    expect(db.actions.get(5)!['status']).toBe('uncertain');
    expect(verifyOnAmazon).not.toHaveBeenCalled();
    await expect(svc.bmateService.decide(7, 192, 5, true)).rejects.toThrow(/may or may not have reached Amazon/);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('an item Amazon gave no clear answer for is uncertain, not "done"', async () => {
    card('pending');
    execute.mockResolvedValue({ affected_count: 0, failed_count: 1, actions: [{ entity_id: 'k1', status: 'failed', error: 'Outcome unknown, check on Amazon before trying again: Amazon Ads API 500: x' }] });
    const out = await svc.bmateService.decide(7, 192, 5, true);
    expect(out.status).toBe('uncertain');
    expect(out.text).toMatch(/may or may not have been made/);
  });

  it('a plain refusal is failed', async () => {
    card('pending');
    execute.mockRejectedValue(new AmazonAdsError('Amazon Ads API 400: bad', 400, false));
    expect((await svc.bmateService.decide(7, 192, 5, true)).status).toBe('failed');
  });

  // A task waiting for this card is looked up only after the card's outcome is stored.
  const taskLookup = (q: string) => q.startsWith('SELECT s.task_id, t.user_id, t.marketplace_id, t.status FROM bmate_task_steps');
  it('after Confirm, Cancel or expiry, a task waiting for the card is looked up once the outcome is stored', async () => {
    card('pending');
    execute.mockResolvedValue({ affected_count: 1, failed_count: 0, actions: [{ entity_id: 'k1', status: 'success', new_value: 0.5 }] });
    await svc.bmateService.decide(7, 192, 5, true);
    const stored = db.queries.findIndex((q) => q.startsWith('UPDATE bmate_actions SET status = ?, result = ? WHERE id = ?'));
    const looked = db.queries.findIndex(taskLookup);
    expect(stored).toBeGreaterThanOrEqual(0);
    expect(looked).toBeGreaterThan(stored);

    card('pending'); db.queries = [];
    await svc.bmateService.decide(7, 192, 5, false);
    expect(db.queries.filter(taskLookup)).toHaveLength(1);

    card('pending', { created_at: Math.floor(Date.now() / 1000) - 3700 }); db.queries = [];
    await expect(svc.bmateService.decide(7, 192, 5, true)).rejects.toThrow(/over an hour old/);
    expect(db.queries.filter(taskLookup)).toHaveLength(1);
    expect(execute).toHaveBeenCalledTimes(1);
  });
});

describe('stale running changes', () => {
  it('marks only stale ones uncertain, once, tells the chat, and never re-runs them', async () => {
    const now = 2_000_000_000;
    db.actions.set(1, { id: 1, conversation_id: 1, tool: 'change_campaign', status: 'running', decided_at: now - svc.STALE_RUNNING_SECONDS - 5 });
    db.actions.set(2, { id: 2, conversation_id: 1, tool: 'change_campaign', status: 'running', decided_at: now - 60 });
    db.actions.set(3, { id: 3, conversation_id: 1, tool: 'change_campaign', status: 'done', decided_at: now - 99_999 });
    expect(await svc.recoverStaleActions(now)).toBe(1);
    expect(db.actions.get(1)!['status']).toBe('uncertain');
    expect(db.actions.get(2)!['status']).toBe('running');
    expect(db.actions.get(3)!['status']).toBe('done');
    expect(String(db.messages.at(-1)!['content'])).toMatch(/did not run it again/);
    expect(await svc.recoverStaleActions(now)).toBe(0);
    expect(execute).not.toHaveBeenCalled();
  });
});

describe('History attribution', () => {
  const ev = { marketplace_id: 'M', entity_type: 'keyword' as const, field: 'bid' as const, old_value: '1', new_value: '0.9', source: 'you' as const };
  it("a 'you' row inside a B Mate run is written as bmate with the action id", async () => {
    const r = await withChangeSource({ source: 'bmate', sourceId: 42 }, async () => attributed(ev as never));
    expect(r).toMatchObject({ source: 'bmate', source_id: 42, source_name: 'B Mate' });
  });
  it('outside a B Mate run, and for automation rows, nothing changes', async () => {
    expect(attributed(ev as never).source).toBe('you');
    const r = await withChangeSource({ source: 'bmate', sourceId: 42 }, async () => attributed({ ...ev, source: 'rule' } as never));
    expect(r.source).toBe('rule');
  });
});

describe('third-party text and automatic changes', () => {
  it('after a search-term lookup in the same reply, a small change becomes a card instead of running', async () => {
    prepare.mockResolvedValueOnce({ summary: 'Change 1 bid', args: { updates: [{ keyword_id: 'k1', bid: 0.5 }] }, auto: true } as never);
    chatWithTools
      .mockResolvedValueOnce(reply({ calls: [{ name: 'list_search_terms' }] }))
      .mockResolvedValueOnce(reply({ calls: [{ name: 'change_keyword_bids', args: { updates: [{ keyword_id: 'k1', change_percent: -10 }] } }] }))
      .mockResolvedValueOnce(reply({ content: 'Proposed.' }));
    await send('Lower the bid of keyword k1 by 10% if its search terms waste money');
    expect(execute).not.toHaveBeenCalled();
    expect([...db.actions.values()][0]).toMatchObject({ tool: 'change_keyword_bids', status: 'pending' });
  });

  it('without such a lookup, the same small change still runs on its own (existing rule unchanged)', async () => {
    prepare.mockResolvedValueOnce({ summary: 'Change 1 bid', args: { updates: [{ keyword_id: 'k1', bid: 0.5 }] }, auto: true } as never);
    execute.mockResolvedValue({ affected_count: 1, failed_count: 0, actions: [{ entity_id: 'k1', status: 'success', new_value: 0.5 }] });
    chatWithTools
      .mockResolvedValueOnce(reply({ calls: [{ name: 'change_keyword_bids', args: { updates: [{ keyword_id: 'k1', change_percent: -10 }] } }] }))
      .mockResolvedValueOnce(reply({ content: 'Done.' }));
    await send('Lower the bid of keyword k1 by 10%');
    expect(execute).toHaveBeenCalledTimes(1);
  });
});


// Found on a real chat (account 192): the analysis finished in 3 s, so its result was posted
// ABOVE B Mate's own reply, which then said "results will appear in a minute or two".
describe('a task started in a chat turn', () => {
  it('is queued only after the reply is stored, so its result lands below it', async () => {
    let messagesAtQueue = -1;
    const enqueueSpy = vi.spyOn(bmateTaskService, 'enqueue').mockImplementation(async () => { messagesAtQueue = db.messages.length; return true; });
    chatWithTools
      .mockResolvedValueOnce(reply({ calls: [{ name: 'start_performance_analysis', args: { days: 30 } }] }))
      .mockResolvedValueOnce(reply({ content: 'The analysis has started for the last 30 days.' }));
    await send('last 30 days performance analysis');
    expect(enqueueSpy).toHaveBeenCalledTimes(1);
    expect(enqueueSpy).toHaveBeenCalledWith(77, 192);
    const replyIndex = db.messages.findIndex((m) => m['content'] === 'The analysis has started for the last 30 days.');
    expect(replyIndex).toBeGreaterThanOrEqual(0);
    expect(messagesAtQueue).toBe(db.messages.length);
    expect(messagesAtQueue).toBeGreaterThan(replyIndex);
  });

  it('a turn without a task queues nothing', async () => {
    const enqueueSpy = vi.spyOn(bmateTaskService, 'enqueue').mockResolvedValue(true);
    chatWithTools.mockResolvedValueOnce(reply({ content: 'Hello.' }));
    await send('What is my ACoS target?');
    expect(enqueueSpy).not.toHaveBeenCalled();
  });
});
