/**
 * Durable B Mate tasks (services/bmate-task.service.ts), with the database faked in memory and
 * the read tools mocked: steps persist before running, run in order, wait for the admin's
 * card, never execute a change themselves, claim atomically, retry only reads, recover after a
 * crash without re-running a change, and stay inside their own account.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const db = { tasks: new Map<number, Row>(), steps: [] as Row[], actions: new Map<number, Row>(), seq: 1, messages: [] as Row[], conversations: new Map<number, Row>() };

const q = vi.fn(async (sql: string, p: unknown[] = []): Promise<unknown> => {
  const s = sql.replace(/\s+/g, ' ').trim();
  const stepById = (id: unknown) => db.steps.find((x) => x['id'] === Number(id));
  if (s.startsWith('SELECT user_id, conversation_id, tool FROM bmate_actions')) return [[db.actions.get(Number(p[0]))].filter(Boolean)];
  if (s.startsWith('SELECT status, user_id, result FROM bmate_actions')) return [[db.actions.get(Number(p[0]))].filter(Boolean)];
  if (s.startsWith('SELECT status FROM bmate_actions')) return [[db.actions.get(Number(p[0]))].filter(Boolean)];
  if (s.startsWith('INSERT INTO bmate_tasks')) {
    const id = db.seq++;
    db.tasks.set(id, { id, conversation_id: p[0], admin_id: p[1], user_id: p[2], marketplace_id: p[3], intent: p[4], status: 'planned', updated_at: p[8] });
    return [{ insertId: id }];
  }
  if (s.startsWith('INSERT INTO bmate_task_steps')) {
    const id = 1000 + db.steps.length;
    db.steps.push({ id, task_id: p[0], seq: p[1], kind: p[2], tool: p[3], args: p[4], action_id: p[5], status: 'pending', attempts: 0, started_at: null });
    return [{ insertId: id }];
  }
  if (s.startsWith('SELECT * FROM bmate_task_steps WHERE task_id = ?')) {
    return [db.steps.filter((x) => x['task_id'] === Number(p[0])).sort((a, b) => Number(a['seq']) - Number(b['seq'])).map((x) => ({ ...x }))];
  }
  if (s.startsWith(`UPDATE bmate_task_steps SET status = 'running'`)) {
    const st = stepById(p[1]);
    if (!st || st['status'] !== 'pending') return [{ affectedRows: 0 }];
    Object.assign(st, { status: 'running', attempts: Number(st['attempts']) + 1, started_at: p[0] });
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('UPDATE bmate_task_steps SET status = ?, failure = ?, result = ?, finished_at = ?, not_before = ?')) {
    const st = stepById(p[5]);
    if (!st || st['status'] !== 'running') return [{ affectedRows: 0 }];
    Object.assign(st, { status: p[0], failure: p[1], result: p[2], not_before: p[4] });
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('SELECT s.task_id, t.user_id, t.marketplace_id, t.status FROM bmate_task_steps s JOIN bmate_tasks t')) {
    return [db.steps.filter((x) => x['action_id'] === Number(p[0]) && x['kind'] === 'action' && x['status'] === 'pending')
      .map((x) => { const t = db.tasks.get(Number(x['task_id']))!; return { task_id: x['task_id'], user_id: t['user_id'], marketplace_id: t['marketplace_id'], status: t['status'] }; })];
  }
  if (s.startsWith(`UPDATE bmate_tasks SET status = 'cancelled', error = ?`)) {
    const t = db.tasks.get(Number(p[3]));
    if (t && ['planned', 'running', 'waiting'].includes(String(t['status']))) Object.assign(t, { status: 'cancelled', error: p[0] });
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith(`UPDATE bmate_tasks SET status = 'running', updated_at = ? WHERE id = ? AND status = 'waiting'`)) {
    const t = db.tasks.get(Number(p[1]));
    if (t?.['status'] !== 'waiting') return [{ affectedRows: 0 }];
    t['status'] = 'running';
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith(`UPDATE bmate_task_steps SET status = 'pending', attempts = attempts - 1`)) {
    const st = stepById(p[0]);
    if (st?.['status'] === 'running') Object.assign(st, { status: 'pending', attempts: Number(st['attempts']) - 1, started_at: null });
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith(`UPDATE bmate_task_steps SET status = 'cancelled'`)) {
    for (const st of db.steps) if (st['task_id'] === Number(p[0]) && st['status'] === 'pending') st['status'] = 'cancelled';
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith(`SELECT id, task_id, kind, attempts FROM bmate_task_steps WHERE status = 'running'`)) {
    return [db.steps.filter((x) => x['status'] === 'running' && Number(x['started_at']) < Number(p[0]))];
  }
  if (s.startsWith('UPDATE bmate_task_steps SET status = ?, failure = ?, started_at')) {
    const st = stepById(p[2]);
    if (!st || st['status'] !== 'running' || Number(st['started_at']) >= Number(p[3])) return [{ affectedRows: 0 }];
    Object.assign(st, { status: p[0], failure: p[1] });
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('SELECT status FROM bmate_tasks') || s.startsWith('SELECT * FROM bmate_tasks')) return [[db.tasks.get(Number(p[0]))].filter(Boolean)];
  if (s.startsWith('UPDATE bmate_tasks SET status = ?, steps_done = ?')) {
    const t = db.tasks.get(Number(p[p.length - 1]));
    if (t && t['status'] !== 'cancelled') Object.assign(t, { status: p[0], steps_done: p[1], updated_at: p[2] });
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith(`UPDATE bmate_tasks SET status = 'cancelled'`)) {
    const t = db.tasks.get(Number(p[2]));
    if (t && !['done', 'failed', 'cancelled'].includes(String(t['status']))) t['status'] = 'cancelled';
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith('UPDATE bmate_tasks SET error = ?')) { const t = db.tasks.get(Number(p[2])); if (t) t['error'] = p[0]; return [{ affectedRows: 1 }]; }
  if (s.startsWith('UPDATE bmate_tasks SET summary = ?')) { const t = db.tasks.get(Number(p[2])); if (t) t['summary'] = p[0]; return [{ affectedRows: 1 }]; }
  if (s.startsWith(`UPDATE bmate_tasks SET status = 'failed'`)) {
    const t = db.tasks.get(Number(p[2]));
    if (t && ['planned', 'running'].includes(String(t['status']))) t['status'] = 'failed';
    return [{ affectedRows: 1 }];
  }
  if (s.startsWith(`SELECT id, user_id FROM bmate_tasks WHERE status IN ('planned', 'running')`)) {
    return [[...db.tasks.values()].filter((t) => ['planned', 'running'].includes(String(t['status'])) && Number(t['updated_at']) < Number(p[0]))];
  }
  if (s.startsWith('SELECT user_id, marketplace_id FROM bmate_conversations')) return [[db.conversations.get(Number(p[0]))].filter(Boolean)];
  if (s.startsWith('INSERT INTO bmate_actions')) {
    const id = 500 + db.actions.size;
    db.actions.set(id, { id, conversation_id: p[0], admin_id: p[1], user_id: p[2], tool: 'pause_or_enable_keywords', args: p[4], summary: p[5], status: 'pending' });
    return [{ insertId: id }];
  }
  if (s.startsWith('INSERT INTO bmate_messages')) { db.messages.push({ conversation_id: p[0], content: p[1] }); return [{ insertId: db.messages.length }]; }
  if (s.startsWith('UPDATE bmate_conversations')) return [{ affectedRows: 1 }];
  throw new Error(`unexpected SQL in test: ${s.slice(0, 80)}`);
});

vi.mock('../../config/db.js', () => ({ pool: { query: (s: string, p?: unknown[]) => q(s, p) } }));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById: vi.fn(async () => ({ db_name: 'esf_db_test', user_type: 3 })) } }));

const readA = vi.fn(async (..._a: unknown[]): Promise<Row> => ({ campaigns: [] }));
const readB = vi.fn(async (..._a: unknown[]): Promise<Row> => ({ keywords: [] }));
const readOverview = vi.fn(async (..._a: unknown[]): Promise<Row> => ({}));
const readTerms = vi.fn(async (..._a: unknown[]): Promise<Row> => ({ search_terms: [] }));
const writeExecute = vi.fn();
const pausePrepare = vi.fn(async (_c: unknown, a: Row) => ({ summary: `Pause ${(a['keyword_ids'] as string[]).length} keyword(s)`, args: { updates: a['keyword_ids'] }, auto: true }));
const pauseExecute = vi.fn();
vi.mock('../../services/bmate-tools.service.js', async () => {
  const { periodOf, ToolRefused } = await vi.importActual<typeof import('../../services/bmate-tools.service.js')>('../../services/bmate-tools.service.js');
  return {
    periodOf, ToolRefused,
    toolKind: (n: string) => (n.startsWith('list_') || n === 'account_overview' ? 'read' : 'write'),
    bmateReadTools: {
      list_campaigns: (...a: unknown[]) => readA(...(a as [])), list_keywords: (...a: unknown[]) => readB(...(a as [])),
      account_overview: (...a: unknown[]) => readOverview(...(a as [])), list_search_terms: (...a: unknown[]) => readTerms(...(a as [])),
    },
    bmateWriteTools: {
      change_keyword_bids: { prepare: vi.fn(), execute: (...a: unknown[]) => writeExecute(...a) },
      pause_or_enable_keywords: { prepare: (c: unknown, a: Row) => pausePrepare(c, a), execute: (...a: unknown[]) => pauseExecute(...a) },
    },
  };
});

const queueAdd = vi.fn(async () => ({ id: 'j' }));
vi.mock('../../lib/queue.js', () => ({ bmateTaskQueue: { add: (...a: unknown[]) => queueAdd(...(a as [])) } }));

const { bmateTaskService: svc, taskStatusOf, classifyFailure, stepFromAction, MAX_STEP_ATTEMPTS, STALE_STEP_SECONDS, STALLED_TASK_SECONDS } = await import('../../services/bmate-task.service.js');
const { bmateAnalysisTaskService, buildAnalysis, ANALYSIS_INTENT } = await import('../../services/bmate-analysis-task.service.js');

const base = { conversationId: 1, adminId: 7, userId: 192, marketplaceId: 'ATVPDKIKX0DER', intent: 'optimise' };

beforeEach(() => {
  db.tasks = new Map(); db.steps = []; db.actions = new Map(); db.seq = 1; db.messages = []; db.conversations = new Map([[1, { user_id: 192, marketplace_id: 'ATVPDKIKX0DER' }]]);
  readA.mockReset().mockResolvedValue({ campaigns: [] }); readB.mockReset().mockResolvedValue({ keywords: [] }); writeExecute.mockReset();
  readOverview.mockReset().mockResolvedValue({}); readTerms.mockReset().mockResolvedValue({ search_terms: [] });
  pausePrepare.mockClear(); pauseExecute.mockReset(); queueAdd.mockReset().mockResolvedValue({ id: 'j' });
  db.actions.set(50, { id: 50, user_id: 192, conversation_id: 1, tool: 'change_keyword_bids', status: 'pending', result: null });
});

describe('task state model (pure)', () => {
  it('derives the task status from its steps', () => {
    expect(taskStatusOf([{ kind: 'read', status: 'pending' }], 'planned')).toBe('planned');
    expect(taskStatusOf([{ kind: 'read', status: 'done' }, { kind: 'action', status: 'pending' }], 'running', false)).toBe('waiting');
    expect(taskStatusOf([{ kind: 'read', status: 'done' }, { kind: 'action', status: 'skipped' }], 'running')).toBe('done');
    expect(taskStatusOf([{ kind: 'action', status: 'uncertain' }], 'running')).toBe('failed');
    expect(taskStatusOf([{ kind: 'read', status: 'done' }], 'cancelled')).toBe('cancelled');
  });
  it('classifies failures and maps card outcomes', () => {
    expect(classifyFailure({ ambiguous: true })).toBe('ambiguous');
    expect(classifyFailure({ status: 400 })).toBe('permanent');
    expect(classifyFailure({ status: 429 })).toBe('retryable');
    expect(classifyFailure(new Error('timeout'))).toBe('retryable');
    expect(stepFromAction('pending')).toBeNull();
    expect(stepFromAction('cancelled')).toBe('skipped');
    expect(stepFromAction('uncertain')).toBe('uncertain');
  });
});

describe('creating a task', () => {
  it('persists every step in order before anything runs', async () => {
    const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_campaigns' }, { kind: 'action', tool: 'change_keyword_bids', action_id: 50 }, { kind: 'read', tool: 'list_keywords' }] });
    expect(db.tasks.get(id)!['status']).toBe('planned');
    expect(db.steps.map((s) => [s['seq'], s['tool'], s['status']])).toEqual([[1, 'list_campaigns', 'pending'], [2, 'change_keyword_bids', 'pending'], [3, 'list_keywords', 'pending']]);
    expect(readA).not.toHaveBeenCalled();
  });
  it('refuses a card of another account or chat, and a change tool as a read step', async () => {
    db.actions.set(51, { id: 51, user_id: 999, conversation_id: 1, tool: 'change_keyword_bids' });
    await expect(svc.createTask({ ...base, steps: [{ kind: 'action', tool: 'change_keyword_bids', action_id: 51 }] })).rejects.toThrow(/not a change_keyword_bids card of this chat/);
    await expect(svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'change_keyword_bids' }] })).rejects.toThrow(/not a read tool/);
    expect(db.tasks.size).toBe(0);
  });
});

describe('processing a task', () => {
  it('runs reads in order, waits for the undecided card, then finishes once the admin confirmed it', async () => {
    const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_campaigns' }, { kind: 'action', tool: 'change_keyword_bids', action_id: 50 }, { kind: 'read', tool: 'list_keywords' }] });
    expect(await svc.processTask(id)).toBe('waiting');
    expect(readA).toHaveBeenCalledTimes(1);
    expect(readB).not.toHaveBeenCalled();
    expect(db.steps[1]).toMatchObject({ status: 'pending', attempts: 0 });
    // The admin confirmed the card through the normal Confirm path (runAction), which made it done.
    db.actions.get(50)!['status'] = 'done';
    expect(await svc.processTask(id)).toBe('done');
    expect(readA).toHaveBeenCalledTimes(1);
    expect(readB).toHaveBeenCalledTimes(1);
    expect(writeExecute).not.toHaveBeenCalled();
  });

  it('an uncertain card fails the task and nothing is run again', async () => {
    db.actions.get(50)!['status'] = 'uncertain';
    const id = await svc.createTask({ ...base, steps: [{ kind: 'action', tool: 'change_keyword_bids', action_id: 50 }, { kind: 'read', tool: 'list_keywords' }] });
    expect(await svc.processTask(id)).toBe('failed');
    expect(db.steps[0]).toMatchObject({ status: 'uncertain', failure: 'ambiguous' });
    expect(readB).not.toHaveBeenCalled();
    expect(writeExecute).not.toHaveBeenCalled();
  });

  it('a cancelled card skips its step and the task carries on', async () => {
    db.actions.get(50)!['status'] = 'cancelled';
    const id = await svc.createTask({ ...base, steps: [{ kind: 'action', tool: 'change_keyword_bids', action_id: 50 }, { kind: 'read', tool: 'list_keywords' }] });
    expect(await svc.processTask(id)).toBe('done');
    expect(db.steps[0]!['status']).toBe('skipped');
  });

  it('a passing read failure is retried later through a delayed job, up to the limit, then fails', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-29T10:00:00Z'));
      readA.mockRejectedValue(new Error('socket hang up'));
      const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_campaigns' }] });
      expect(await svc.processTask(id)).toBe('running');
      expect(readA).toHaveBeenCalledTimes(1);
      const first = queueAdd.mock.calls.at(-1)! as unknown as [string, unknown, { jobId: string; delay: number }];
      expect(first[2].jobId).toBe(`bmate-task-${id}-s1a1`);
      expect(first[2].delay).toBeGreaterThanOrEqual(5000);
      // Too early: the step waits out its backoff, nothing runs.
      expect(await svc.processTask(id)).toBe('running');
      expect(readA).toHaveBeenCalledTimes(1);
      vi.setSystemTime(new Date('2026-10-29T10:01:00Z'));
      expect(await svc.processTask(id)).toBe('running');
      vi.setSystemTime(new Date('2026-10-29T10:05:00Z'));
      expect(await svc.processTask(id)).toBe('failed');
      expect(readA).toHaveBeenCalledTimes(MAX_STEP_ATTEMPTS);
      expect(String(db.tasks.get(id)!['error'])).toMatch(/socket hang up/);
    } finally {
      vi.useRealTimers();
    }
  });

  it('a permanent read failure fails at once, with no retry job', async () => {
    readB.mockRejectedValue(Object.assign(new Error('bad'), { status: 400 }));
    const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_keywords' }] });
    expect(await svc.processTask(id)).toBe('failed');
    expect(readB).toHaveBeenCalledTimes(1);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  it('the backoff grows, is capped, and is jittered', async () => {
    const { retryDelaySeconds, RETRY_MAX_SECONDS } = await import('../../services/bmate-task.service.js');
    expect([1, 2, 3, 4].map((a) => retryDelaySeconds(a, () => 0))).toEqual([5, 10, 20, 40]);
    expect(retryDelaySeconds(20, () => 0)).toBe(RETRY_MAX_SECONDS);
    expect(retryDelaySeconds(1, () => 1)).toBe(7);
  });

  it('a retry interrupted by a crash keeps its wait and is picked up by the sweep', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-29T10:00:00Z'));
      readA.mockRejectedValueOnce(new Error('socket hang up'));
      queueAdd.mockResolvedValueOnce({ id: 'first' }).mockRejectedValueOnce(new Error('redis down'));
      const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_campaigns' }] });
      await svc.enqueue(id, 192);
      expect(await svc.processTask(id)).toBe('running');
      expect(db.steps[0]).toMatchObject({ status: 'pending', attempts: 1 });
      expect(Number(db.steps[0]!['not_before'])).toBeGreaterThan(Math.floor(Date.now() / 1000));
      vi.setSystemTime(new Date('2026-10-29T10:20:00Z'));
      expect(await svc.requeueStalledTasks()).toBe(1);
      expect(await svc.processTask(id)).toBe('done');
      expect(readA).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('two workers cannot claim the same step', async () => {
    const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_campaigns' }] });
    const [a, b] = await Promise.all([svc.claimNextStep(id), svc.claimNextStep(id)]);
    expect([a, b].filter(Boolean)).toHaveLength(1);
  });

  it('does nothing for a cancelled task', async () => {
    const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_campaigns' }] });
    await svc.cancelTask(id, 192);
    expect(await svc.processTask(id)).toBe('cancelled');
    expect(readA).not.toHaveBeenCalled();
    expect(db.steps[0]!['status']).toBe('cancelled');
  });
});

describe('restart recovery', () => {
  it('a stale read goes back to pending, a stale action becomes uncertain, a recent one is left alone', async () => {
    const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_campaigns' }, { kind: 'action', tool: 'change_keyword_bids', action_id: 50 }, { kind: 'read', tool: 'list_keywords' }] });
    const now = 2_000_000_000;
    Object.assign(db.steps[0]!, { status: 'running', attempts: 1, started_at: now - STALE_STEP_SECONDS - 1 });
    Object.assign(db.steps[1]!, { status: 'running', attempts: 1, started_at: now - STALE_STEP_SECONDS - 1 });
    Object.assign(db.steps[2]!, { status: 'running', attempts: 1, started_at: now - 10 });
    expect(await svc.recoverInterruptedSteps(now)).toBe(2);
    expect(db.steps.map((s) => s['status'])).toEqual(['pending', 'uncertain', 'running']);
    expect(db.tasks.get(id)!['status']).toBe('failed');
    expect(await svc.recoverInterruptedSteps(now)).toBe(0);
    expect(writeExecute).not.toHaveBeenCalled();
  });
});

describe('account boundaries', () => {
  it('another account cannot read or cancel a task', async () => {
    const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_campaigns' }] });
    await expect(svc.getTask(id, 999)).rejects.toThrow(/not found/);
    await expect(svc.cancelTask(id, 999)).rejects.toThrow(/not found/);
    expect(db.tasks.get(id)!['status']).toBe('planned');
  });
});

const ymdAgo = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
const startAnalysis = (extra: Row = {}) => bmateAnalysisTaskService.start({ conversationId: 1, adminId: 7, userId: 192, marketplaceId: 'ATVPDKIKX0DER', days: 30, ...extra });

describe('queueing a task', () => {
  it('writes the task and its seven steps first, then queues a job carrying only ids', async () => {
    const r = await startAnalysis();
    expect(r.status).toBe('queued');
    expect(db.steps.map((x) => x['tool'])).toEqual(['account_overview', 'list_campaigns', 'list_keywords', 'list_search_terms', 'list_keywords', 'list_search_terms', ANALYSIS_INTENT]);
    // Only the campaign read is required; every other read is optional.
    expect(db.steps.filter((x) => x['kind'] === 'read').map((x) => JSON.parse(String(x['args'] ?? '{}'))['optional'] === true)).toEqual([true, false, true, true, true, true]);
    expect(queueAdd).toHaveBeenCalledWith('process-task', { taskId: r.task_id, userId: 192 }, { jobId: `bmate-task-${r.task_id}` });
    expect(readA).not.toHaveBeenCalled();
  });

  it('a failed enqueue keeps the task, says so, and the sweep queues it again later', async () => {
    queueAdd.mockRejectedValueOnce(new Error('redis down'));
    const r = await startAnalysis();
    expect(r.status).toBe('planned');
    expect(db.tasks.get(r.task_id)!['error']).toMatch(/retried automatically/);
    const later = Math.floor(Date.now() / 1000) + STALLED_TASK_SECONDS + 5;
    expect(await svc.requeueStalledTasks(later)).toBe(1);
    expect(queueAdd).toHaveBeenLastCalledWith('process-task', { taskId: r.task_id, userId: 192 }, { jobId: expect.stringMatching(new RegExp(`^bmate-task-${r.task_id}-r\\d+$`)) });
  });

  it("refuses a bad period or another account's chat, and writes nothing", async () => {
    await expect(startAnalysis({ days: undefined, start_date: '2026-09-30', end_date: '2026-09-01' })).rejects.toThrow(/start date is after the end date/);
    db.conversations.set(2, { user_id: 999, marketplace_id: 'ATVPDKIKX0DER' });
    await expect(startAnalysis({ conversationId: 2 })).rejects.toThrow(/not found for this account/);
    expect(db.tasks.size).toBe(0);
    expect(queueAdd).not.toHaveBeenCalled();
  });
});

describe('the worker job (runJob)', () => {
  it('a duplicate delivery does nothing more once the task is done', async () => {
    const r = await startAnalysis();
    expect(await svc.runJob({ taskId: r.task_id, userId: 192 }, false)).toBe('done');
    expect(await svc.runJob({ taskId: r.task_id, userId: 192 }, false)).toBe('done');
    expect(readA).toHaveBeenCalledTimes(1);
    expect(readOverview).toHaveBeenCalledTimes(1);
  });

  it('two workers on the same task run every step exactly once, in order', async () => {
    const r = await startAnalysis();
    const order: string[] = [];
    readOverview.mockImplementation(async () => { order.push('overview'); return {}; });
    readA.mockImplementation(async () => { order.push('campaigns'); return { campaigns: [] }; });
    await Promise.all([svc.runJob({ taskId: r.task_id, userId: 192 }, false), svc.runJob({ taskId: r.task_id, userId: 192 }, false)]);
    await svc.runJob({ taskId: r.task_id, userId: 192 }, false);
    expect(order).toEqual(['overview', 'campaigns']);
    expect(readB).toHaveBeenCalledTimes(2);
    expect(db.tasks.get(r.task_id)!['status']).toBe('done');
  });

  it('a job naming another account is ignored', async () => {
    const r = await startAnalysis();
    expect(await svc.runJob({ taskId: r.task_id, userId: 999 }, true)).toBe('failed');
    expect(readOverview).not.toHaveBeenCalled();
    expect(db.tasks.get(r.task_id)!['status']).toBe('planned');
  });

  it('an unexpected error fails the task only on the last attempt', async () => {
    const r = await startAnalysis();
    const { userRepository } = await import('../../repositories/user.repository.js');
    vi.mocked(userRepository.findById).mockRejectedValueOnce(new Error('db gone')).mockRejectedValueOnce(new Error('db gone'));
    await expect(svc.runJob({ taskId: r.task_id, userId: 192 }, false)).rejects.toThrow('db gone');
    expect(db.tasks.get(r.task_id)!['status']).toBe('planned');
    await expect(svc.runJob({ taskId: r.task_id, userId: 192 }, true)).rejects.toThrow('db gone');
    expect(db.tasks.get(r.task_id)).toMatchObject({ status: 'failed', error: 'db gone' });
  });

  it('a read that keeps failing ends the task as failed with the reason, after its retries', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2026-10-29T10:00:00Z'));
      const r = await startAnalysis();
      readA.mockRejectedValue(new Error('timed out after 120000 ms'));
      for (let i = 0; i < MAX_STEP_ATTEMPTS; i++) {
        await svc.runJob({ taskId: r.task_id, userId: 192 }, false);
        vi.setSystemTime(new Date(Date.now() + 10 * 60_000));
      }
      expect(db.tasks.get(r.task_id)!['status']).toBe('failed');
      expect(readA).toHaveBeenCalledTimes(MAX_STEP_ATTEMPTS);
      expect(String(db.tasks.get(r.task_id)!['error'])).toMatch(/list_campaigns: timed out/);
      expect(db.messages).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the performance analysis', () => {
  it('reports what the data covers, recommends, posts in the chat and leaves ONE pending card, changing nothing', async () => {
    readOverview.mockResolvedValue({ ads: { data_through: ymdAgo(3) }, marketplace: { currency: '£' } });
    readA.mockResolvedValue({ currency: '£', total_matching: 3, campaigns: [
      { campaign_id: 'c1', name: 'Winners', spend: 100, sales: 500 },
      { campaign_id: 'c2', name: 'Burner', spend: 40, sales: 0 },
    ] });
    readB
      .mockResolvedValueOnce({ keywords: [
        { keyword_id: 'k1', text: 'cheap cards', spend: 12, sales: 0, clicks: 15, state: 'ENABLED', campaign: 'Burner' },
        { keyword_id: 'k2', text: 'rare cards', spend: 3, sales: 0, clicks: 4, state: 'ENABLED', campaign: 'Burner' },
      ] })
      .mockResolvedValueOnce({ keywords: [{ keyword_id: 'k9', text: 'pokemon box', sales: 300, acos: 12 }] });
    readTerms.mockResolvedValue({ search_terms: [{ term: 'free cards', spend: 6, sales: 0, clicks: 9 }] });

    const r = await startAnalysis();
    expect(await svc.runJob({ taskId: r.task_id, userId: 192 }, false)).toBe('done');
    const t = db.tasks.get(r.task_id)!;
    expect(String(t['summary'])).toMatch(/The data only covers .* the newest reports have not arrived yet/);
    expect(String(t['summary'])).toMatch(/Spend £140.00, sales £500.00/);
    expect(String(t['summary'])).toMatch(/Pause 1 keyword\(s\) that took 10\+ clicks/);
    expect(pausePrepare).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ keyword_ids: ['k1'], state: 'PAUSED' }));
    const cards = [...db.actions.values()].filter((a) => a['tool'] === 'pause_or_enable_keywords');
    expect(cards).toHaveLength(1);
    expect(cards[0]!['status']).toBe('pending');
    expect(pauseExecute).not.toHaveBeenCalled();
    expect(writeExecute).not.toHaveBeenCalled();
    expect(db.messages).toHaveLength(1);
    expect(db.messages[0]!['content']).toBe(t['summary']);
    const compute = db.steps.find((x) => x['tool'] === ANALYSIS_INTENT)!;
    expect(JSON.parse(String(compute['result']))).toMatchObject({ card_id: cards[0]!['id'], coverage: { complete: false } });
  });

  it('a crash during the analysis step is not run again (it may have made a card)', async () => {
    const r = await startAnalysis();
    const now = 2_000_000_000;
    for (const st of db.steps) Object.assign(st, { status: 'done', result: '{}' });
    Object.assign(db.steps.at(-1)!, { status: 'running', attempts: 1, started_at: now - STALE_STEP_SECONDS - 1 });
    expect(await svc.recoverInterruptedSteps(now)).toBe(1);
    expect(db.steps.at(-1)).toMatchObject({ status: 'uncertain', failure: 'ambiguous' });
    expect(await svc.runJob({ taskId: r.task_id, userId: 192 }, false)).toBe('failed');
    expect(pausePrepare).not.toHaveBeenCalled();
  });

  it('with no data it says so and makes no card', () => {
    const a = buildAnalysis({ from: '2026-09-01', to: '2026-09-30', currency: '£', dataFrom: null, dataThrough: null, campaigns: [], totalCampaigns: 0, wastedKeywords: [], wastedTerms: [], topKeywords: [] });
    expect(a.coverage).toMatchObject({ complete: false, days: 0 });
    expect(a.text).toMatch(/no advertising data for 2026-09-01 to 2026-09-30/);
    expect(a.pause_candidates).toEqual([]);
    expect(a.recommendations).toEqual([]);
  });

  it('says data starts later than asked, and never calls that "no sales"', () => {
    const a = buildAnalysis({ from: '2026-09-01', to: '2026-09-30', currency: '£', dataFrom: '2026-09-21', dataThrough: '2026-09-30', campaigns: [{ name: 'A', spend: 1, sales: 2 }], totalCampaigns: 1, wastedKeywords: [], wastedTerms: [], topKeywords: [] });
    expect(a.coverage).toMatchObject({ from: '2026-09-21', to: '2026-09-30', days: 10, complete: false });
    expect(a.coverage.note).toMatch(/10 of the 30 days .* not the same as no sales/);
  });
});


describe('resuming a task after its card is decided', () => {
  const card = { id: 50, user_id: 192, marketplace_id: 'ATVPDKIKX0DER' };
  const waitingTask = async () => {
    const id = await svc.createTask({ ...base, steps: [{ kind: 'read', tool: 'list_campaigns' }, { kind: 'action', tool: 'change_keyword_bids', action_id: 50 }, { kind: 'read', tool: 'list_keywords' }] });
    expect(await svc.processTask(id)).toBe('waiting');
    queueAdd.mockClear();
    return id;
  };

  it('after Confirm (card done) the task is queued once and finishes without re-running earlier steps or the change', async () => {
    const id = await waitingTask();
    db.actions.get(50)!['status'] = 'done';
    expect(await svc.onActionDecided(card, 'done')).toEqual([id]);
    expect(queueAdd).toHaveBeenCalledWith('process-task', { taskId: id, userId: 192 }, { jobId: `bmate-task-${id}-a50` });
    expect(db.tasks.get(id)!['status']).toBe('running');
    // A second call (duplicate Confirm handling) cannot move it again; a duplicate job is harmless.
    await svc.onActionDecided(card, 'done');
    expect(await svc.runJob({ taskId: id, userId: 192 }, false)).toBe('done');
    expect(await svc.runJob({ taskId: id, userId: 192 }, false)).toBe('done');
    expect(readA).toHaveBeenCalledTimes(1);
    expect(readB).toHaveBeenCalledTimes(1);
    expect(writeExecute).not.toHaveBeenCalled();
  });

  it('an uncertain outcome leaves the task waiting with a note, and nothing is replayed', async () => {
    const id = await waitingTask();
    db.actions.get(50)!['status'] = 'uncertain';
    expect(await svc.onActionDecided(card, 'uncertain')).toEqual([]);
    expect(queueAdd).not.toHaveBeenCalled();
    expect(db.tasks.get(id)).toMatchObject({ status: 'waiting' });
    expect(String(db.tasks.get(id)!['error'])).toMatch(/may or may not have reached Amazon/);
    expect(writeExecute).not.toHaveBeenCalled();
  });

  it('a cancelled or expired card cancels the task instead of resuming it', async () => {
    const id = await waitingTask();
    db.actions.get(50)!['status'] = 'cancelled';
    await svc.onActionDecided(card, 'cancelled');
    expect(queueAdd).not.toHaveBeenCalled();
    expect(db.tasks.get(id)!['status']).toBe('cancelled');
    expect(db.steps.filter((x) => x['task_id'] === id).map((x) => x['status'])).toEqual(['done', 'cancelled', 'cancelled']);
  });

  it('a card of another account or marketplace moves no task', async () => {
    const id = await waitingTask();
    await svc.onActionDecided({ ...card, user_id: 999 }, 'done');
    await svc.onActionDecided({ ...card, marketplace_id: 'A1F83G8C2ARO7P' }, 'done');
    expect(queueAdd).not.toHaveBeenCalled();
    expect(db.tasks.get(id)!['status']).toBe('waiting');
  });

  it('a still-pending card (not decided) keeps the task waiting even if a job runs', async () => {
    const id = await waitingTask();
    expect(await svc.runJob({ taskId: id, userId: 192 }, false)).toBe('waiting');
    expect(readB).not.toHaveBeenCalled();
  });
});

describe('analysis quality', () => {
  const cov = (o: Row = {}) => ({ source: 'SP', requested: { from: '2026-09-01', to: '2026-09-30', days: 30 }, available: { from: '2026-01-01', through: '2026-09-30' }, days_with_data: 30, missing_days: 0, gap_days: 0, complete: true, data_through: '2026-09-30', stale: false, note: null, ...o });
  const baseInput = (o: Partial<Parameters<typeof buildAnalysis>[0]> = {}): Parameters<typeof buildAnalysis>[0] => ({
    from: '2026-09-01', to: '2026-09-30', currency: '£', dataFrom: '2026-01-01', dataThrough: '2026-09-30',
    campaigns: [{ name: 'A', spend: 100, sales: 400 }], totalCampaigns: 80, wastedKeywords: [], wastedTerms: [], topKeywords: [],
    coverage: cov() as never, keywordCoverage: cov() as never, ...o,
  });
  const kw = (id: string, o: Row = {}) => ({ keyword_id: id, text: id, spend: 12, sales: 0, clicks: 15, state: 'ENABLED', ...o });
  const term = (t: string, status: string, o: Row = {}) => ({ term: t, spend: 10, sales: 100, orders: 3, clicks: 20, acos: 10, targeting: { status, blocked_in_source: [], blocked_checked: true, reason: status === 'unknown' ? 'The keyword list was last synced 9 days ago, too old to prove a keyword is missing.' : null }, ...o });

  it('totals are account-wide from the read totals, not the sum of the listed top 50', () => {
    const a = buildAnalysis(baseInput({ campaignTotals: { spend: 900, sales: 3000, campaigns: 80 }, wastedKeywords: [kw('k1')], wastedKeywordTotals: { rows: 140, spend: 700 } }));
    expect(a.totals).toMatchObject({ spend: 900, sales: 3000, acos: 30, account_wide: true, campaigns_counted: 80 });
    expect(a.text).toMatch(/all 80 campaign\(s\)/);
    expect(a.text).toMatch(/Keywords that spent with no sale: 140 \(£700.00\)\. The 1 with the most spend are listed\./);
  });

  it('a missing sales figure is not a zero: no "wasted" and no pause for it', () => {
    const a = buildAnalysis(baseInput({ wastedKeywords: [kw('k1', { sales: null }), kw('k2')] }));
    expect(a.wasted_keywords.listed).toBe(1);
    expect(a.pause_candidates).toEqual(['k2']);
    const z = buildAnalysis(baseInput({ campaigns: [{ name: 'A', spend: 50, sales: null }, { name: 'B', spend: 20, sales: 0 }] }));
    expect(z.zero_sale_campaigns.map((c) => c.name)).toEqual(['B']);
  });

  it('no pause card when the keyword data is stale, incomplete or unreadable, and it says why', () => {
    const cases: Array<[Row, RegExp]> = [
      [cov({ stale: true }), /out of date/], [cov({ stale: null }), /freshness is unknown/],
      [cov({ complete: false, missing_days: 4, gap_days: 4 }), /does not cover the whole period/], [cov({ available: null }), /could not be read/],
    ];
    for (const [c, why] of cases) {
      const a = buildAnalysis(baseInput({ keywordCoverage: c as never, wastedKeywords: [kw('k1')] }));
      expect(a.pause_candidates).toEqual([]);
      expect(a.pause_withheld).toMatch(why);
      expect(a.text).toMatch(/no pause is suggested/);
    }
  });

  // Found on real data (account 192): a period ending yesterday is often one day short only
  // because the report has not landed yet; that alone must not block the card.
  it('the newest day not arrived yet (within the usual delay) still allows the card; a late start or a gap does not', () => {
    const tailOnly = cov({ available: { from: '2026-01-01', through: '2026-09-29' }, data_through: '2026-09-29', days_with_data: 29, missing_days: 1, complete: false });
    expect(buildAnalysis(baseInput({ keywordCoverage: tailOnly as never, wastedKeywords: [kw('k1')] })).pause_candidates).toEqual(['k1']);
    const lateStart = cov({ available: { from: '2026-09-10', through: '2026-09-30' }, days_with_data: 21, missing_days: 9, complete: false });
    expect(buildAnalysis(baseInput({ keywordCoverage: lateStart as never, wastedKeywords: [kw('k1')] })).pause_withheld).toMatch(/does not cover the whole period/);
    const tailAndGap = cov({ available: { from: '2026-01-01', through: '2026-09-29' }, data_through: '2026-09-29', days_with_data: 27, missing_days: 3, gap_days: 2, complete: false });
    expect(buildAnalysis(baseInput({ keywordCoverage: tailAndGap as never, wastedKeywords: [kw('k1')] })).pause_withheld).toMatch(/does not cover the whole period/);
    const staleTail = cov({ available: { from: '2026-01-01', through: '2026-09-20' }, data_through: '2026-09-20', days_with_data: 20, missing_days: 10, complete: false, stale: true });
    expect(buildAnalysis(baseInput({ keywordCoverage: staleTail as never, wastedKeywords: [kw('k1')] })).pause_withheld).toMatch(/out of date/);
  });

  // Found on real data (account 192): SD one day late and SB with a hole inside the period
  // combined into "1 missing" and the hole was blamed on the late tail. Holes are kept apart.
  it('a hole in one source is reported even when another source is only late', () => {
    const a = buildAnalysis(baseInput({ dataThrough: '2026-09-29', coverage: cov({ data_through: '2026-09-29', missing_days: 1, gap_days: 1, complete: false }) as never }));
    expect(a.coverage.note).toMatch(/newest reports have not arrived yet/);
    expect(a.coverage.note).toMatch(/1 day\(s\) inside it have no rows in at least one report/);
  });

  it('gaps and stale data in the campaign numbers are stated, not hidden', () => {
    const a = buildAnalysis(baseInput({ coverage: cov({ missing_days: 3, gap_days: 3, complete: false, stale: true }) as never }));
    expect(a.coverage.complete).toBe(false);
    expect(a.coverage.note).toMatch(/3 day\(s\) inside it have no rows in at least one report/);
    expect(a.coverage.note).toMatch(/syncing may have stopped/);
  });

  it('converting terms: only not_found ones with 2+ orders at or below the account ACoS are suggested; unknown never', () => {
    const a = buildAnalysis(baseInput({ campaignTotals: { spend: 100, sales: 400, campaigns: 1 }, convertingTerms: [
      term('red shoes', 'not_found'),
      term('Red  Shoes', 'not_found'),
      term('blue shoes', 'already_targeted'),
      term('green shoes', 'unknown'),
      term('one order', 'not_found', { orders: 1 }),
      term('pricey', 'not_found', { acos: 60 }),
      term('blocked', 'not_found', { targeting: { status: 'not_found', blocked_in_source: [{ campaign_id: 'c1' }], blocked_checked: true } }),
      term('negs unknown', 'not_found', { targeting: { status: 'not_found', blocked_in_source: [], blocked_checked: false } }),
    ] }));
    expect(a.converting_terms).toMatchObject({ checked: 7, already_targeted: 1, unknown: 1, blocked: 1 });
    expect(a.converting_terms!.suggest.map((t) => t.term)).toEqual(['red shoes']);
    expect(a.text).toMatch(/could not check: 1, because The keyword list was last synced 9 days ago/);
    expect(a.text).toMatch(/2\+ orders and an ACoS at or below the account's 25%/);
    expect(a.text).toMatch(/blocked by a negative/);
  });

  // Found on a real chat (account 192): with account-wide counts the advice became "block
  // 7,751 search terms". Only listed terms with 10+ clicks and no sale are suggested.
  it('suggests blocking only search terms with enough clicks to judge', () => {
    const terms = [
      { term: 'yj soft top', spend: 45, sales: 0, clicks: 30 },
      { term: 'rare one', spend: 2, sales: 0, clicks: 1 },
      { term: 'two clicks', spend: 1.5, sales: 0, clicks: 2 },
    ];
    const a = buildAnalysis(baseInput({ wastedTerms: terms, wastedTermTotals: { rows: 7751, spend: 7563.7 } }));
    const rec = a.recommendations.find((r) => /blocking/.test(r))!;
    expect(rec).toMatch(/Consider blocking 1 of the listed search terms that took 10\+ clicks/);
    expect(rec).toMatch(/"yj soft top" \(30 clicks/);
    expect(rec).not.toMatch(/rare one|7751/);
    expect(a.text).toMatch(/Search terms that spent with no sale: 7751/);
    const none = buildAnalysis(baseInput({ wastedTerms: terms.slice(1) }));
    expect(none.recommendations.some((r) => /blocking/.test(r))).toBe(false);
  });

  it('a start from a chat turn writes the task but leaves queueing to the chat', async () => {
    const r = await bmateAnalysisTaskService.start({ conversationId: 1, adminId: 7, userId: 192, marketplaceId: 'ATVPDKIKX0DER', days: 30, deferQueue: true });
    expect(r.status).toBe('planned');
    expect(db.steps.filter((x) => x['task_id'] === r.task_id)).toHaveLength(7);
    expect(queueAdd).not.toHaveBeenCalled();
  });

  // Found on a real chat (account 192): "b07pp4md45" was suggested "as a keyword", and two
  // different auto groups both read "Loose match (auto group)".
  it('suggests an ASIN term as a product target, and names same-named best sellers by campaign', () => {
    const a = buildAnalysis(baseInput({
      campaignTotals: { spend: 100, sales: 400, campaigns: 1 },
      convertingTerms: [term('jeep soft top tj', 'not_found'), term('b07pp4md45', 'not_found')],
      topKeywords: [
        { text: 'Loose match (auto group)', campaign: 'Auto A', sales: 900, acos: 8 },
        { text: 'wrangler soft top', campaign: 'Manual', sales: 500, acos: 5 },
        { text: 'Loose match (auto group)', campaign: 'Auto B', sales: 300, acos: 14 },
      ],
    }));
    const kw = a.recommendations.find((r) => /as keywords/.test(r))!;
    const pt = a.recommendations.find((r) => /as product targets/.test(r))!;
    expect(kw).toMatch(/1 converting search term\(s\) as keywords.*"jeep soft top tj"/);
    expect(kw).not.toMatch(/b07pp4md45/i);
    expect(pt).toMatch(/1 product page\(s\) shoppers bought from as product targets.*B07PP4MD45 \(3 orders/);
    const best = a.recommendations.find((r) => /best sellers/.test(r))!;
    expect(best).toMatch(/Loose match \(auto group\) in Auto A \(£900\.00 sales/);
    expect(best).toMatch(/"wrangler soft top" \(£500\.00/);
    expect(best).toMatch(/Loose match \(auto group\) in Auto B/);
  });

  it('without an account ACoS no converting term is suggested', () => {
    const a = buildAnalysis(baseInput({ campaigns: [{ name: 'A', spend: 100, sales: 0 }], campaignTotals: { spend: 100, sales: 0, campaigns: 1 }, convertingTerms: [term('red shoes', 'not_found')] }));
    expect(a.converting_terms!.suggest).toEqual([]);
  });

  it('missing sources are named, and the attribution note of the data is used', () => {
    const a = buildAnalysis(baseInput({ missingSources: ['converting search terms'], attributionNote: 'Sponsored Products sales and orders use the 14-day attribution window.' }));
    expect(a.text).toMatch(/Could not be read, so left out: converting search terms\./);
    expect(a.text).toMatch(/14-day attribution window/);
  });

  it('an optional read that fails is left out; the task still finishes, names it, and changes nothing', async () => {
    readA.mockResolvedValue({ currency: '£', total_matching: 1, totals_all_matching: { campaigns: 1, spend: 50, sales: 200 }, campaigns: [{ name: 'A', spend: 50, sales: 200 }] });
    readTerms.mockRejectedValue(Object.assign(new Error('bad request'), { status: 400 }));
    const r = await startAnalysis();
    expect(await svc.runJob({ taskId: r.task_id, userId: 192 }, false)).toBe('done');
    const t = db.tasks.get(r.task_id)!;
    expect(String(t['summary'])).toMatch(/Could not be read, so left out: search terms with no sales, converting search terms\./);
    expect(db.steps.filter((x) => x['tool'] === 'list_search_terms').map((x) => x['status'])).toEqual(['skipped', 'skipped']);
    // The optional flag never reaches the tool.
    for (const c of readB.mock.calls) expect((c as unknown[])[1]).not.toHaveProperty('optional');
    expect(pauseExecute).not.toHaveBeenCalled();
    expect(writeExecute).not.toHaveBeenCalled();
  });

  it('the required campaign read failing still fails the task', async () => {
    readA.mockRejectedValue(Object.assign(new Error('bad request'), { status: 400 }));
    const r = await startAnalysis();
    expect(await svc.runJob({ taskId: r.task_id, userId: 192 }, false)).toBe('failed');
    expect(db.messages).toEqual([]);
  });

  it('a stale keyword report means no card is made at all', async () => {
    readA.mockResolvedValue({ currency: '£', total_matching: 1, campaigns: [{ name: 'A', spend: 50, sales: 0 }] });
    readB.mockResolvedValueOnce({ coverage: cov({ stale: true }), keywords: [kw('k1')] }).mockResolvedValueOnce({ keywords: [] });
    const r = await startAnalysis();
    expect(await svc.runJob({ taskId: r.task_id, userId: 192 }, false)).toBe('done');
    expect(pausePrepare).not.toHaveBeenCalled();
    expect([...db.actions.values()].filter((x) => x['tool'] === 'pause_or_enable_keywords')).toHaveLength(0);
    expect(String(db.tasks.get(r.task_id)!['summary'])).toMatch(/no pause is suggested: the keyword report is out of date/);
  });
});
