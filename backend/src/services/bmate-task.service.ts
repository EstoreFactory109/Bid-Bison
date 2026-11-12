/**
 * Durable B Mate tasks: a job of ordered steps that is written to the database BEFORE anything
 * runs, so it outlives one HTTP request and a restart. Foundation only: nothing creates tasks
 * from the chat yet, and no worker drives `processTask` on a schedule (see the end of this
 * header for what is left).
 *
 * Rules that keep it safe:
 *  - A task belongs to one seller account; every read and write checks `user_id`.
 *  - A 'read' step runs a B Mate read tool. Reads may run again after a crash.
 *  - An 'action' step never executes anything itself. It points at a bmate_actions card and
 *    only MIRRORS that card: the admin confirms the card, Confirm runs it through runAction
 *    (the one execution path), and the step takes the card's outcome. So a task can never
 *    bypass approval, and a change is never run twice.
 *  - A step left `running` by a crash: a read goes back to `pending` (up to MAX_ATTEMPTS),
 *    an action step becomes `uncertain` and is never re-run.
 *  - Claiming a step is one conditional UPDATE, so two workers cannot run the same step.
 *
 * Queue: a task is written first, then a `bmate-task` job carrying only its id is queued
 * (workers/bmate-task.worker.ts). The database is the authority; a job for a finished task does
 * nothing, and a duplicate job cannot run a step twice. Tasks that stop moving (a lost job, a
 * failed enqueue, a crash) are queued again by `requeueStalledTasks` from the B Mate sweep.
 *
 * A 'compute' step runs registered code over the earlier steps' results (for example the
 * performance analysis). Like an action step it is never re-run after an interruption: it may
 * create approval cards, and cards must not be created twice.
 */
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { userRepository } from '../repositories/user.repository.js';
import { bmateReadTools, toolKind, type ToolContext } from './bmate-tools.service.js';
import { logger } from '../utils/logger.js';
import { bmateTaskQueue } from '../lib/queue.js';
import { nowSec } from '../utils/time.util.js';

export type TaskStatus = 'planned' | 'running' | 'waiting' | 'done' | 'failed' | 'cancelled';
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'uncertain' | 'skipped' | 'cancelled';
export type StepFailure = 'retryable' | 'permanent' | 'ambiguous';

export type StepKind = 'read' | 'action' | 'compute';
export interface TaskStepInput { kind: StepKind; tool: string; args?: Record<string, unknown>; action_id?: number }
export interface StepRow { id: number; task_id: number; seq: number; kind: StepKind; tool: string; args: string | null; action_id: number | null; status: StepStatus; attempts: number; result?: string | null; not_before?: number | null }

/** A compute step: gets the task row and every step (with earlier results), returns its own result. */
export type ComputeStep = (ctx: ToolContext, task: RowDataPacket, steps: StepRow[], args: Record<string, unknown>) => Promise<unknown>;
const computeSteps = new Map<string, ComputeStep>();
/** Registers the code behind a compute step's `tool` name. */
export function registerComputeStep(name: string, fn: ComputeStep): void { computeSteps.set(name, fn); }

/** A read step that takes longer than this is treated as a passing failure (and retried). */
export const READ_STEP_TIMEOUT_MS = 120_000;
/** Backoff for a read that failed for a passing reason: 5 s, 10 s, 20 s ... up to 2 minutes. */
export const RETRY_BASE_SECONDS = 5;
export const RETRY_MAX_SECONDS = 120;

/**
 * Seconds to wait before attempt `attempt + 1` of a read. Exponential, capped, plus up to 30%
 * jitter so tasks that failed together (one database blip) do not all come back at once.
 * Pure, for the tests.
 */
export function retryDelaySeconds(attempt: number, random: () => number = Math.random): number {
  const base = Math.min(RETRY_MAX_SECONDS, RETRY_BASE_SECONDS * 2 ** Math.max(0, attempt - 1));
  return Math.round(base + base * 0.3 * random());
}

/** A planned or running task whose row has not moved for this long is queued again. */
export const STALLED_TASK_SECONDS = 10 * 60;

function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([p, new Promise<T>((_, reject) => { t = setTimeout(() => reject(new Error(`timed out after ${ms} ms`)), ms); })])
    .finally(() => { if (t) clearTimeout(t); });
}

/** A read step is tried at most this many times (a crash or a passing error). */
export const MAX_STEP_ATTEMPTS = 3;
/** A step still `running` this long after it started was interrupted. */
export const STALE_STEP_SECONDS = 15 * 60;

export class TaskRefused extends Error {}

/**
 * The task's status from its steps. `nextActionDecided` is whether the card behind the next
 * waiting action step has been decided by the admin. Pure, for the tests.
 */
export function taskStatusOf(steps: Array<Pick<StepRow, 'status' | 'kind'> & { attempts?: number }>, current: TaskStatus, nextActionDecided = true): TaskStatus {
  if (current === 'cancelled') return 'cancelled';
  if (!steps.length) return 'done';
  if (steps.some((s) => s.status === 'failed' || s.status === 'uncertain')) return 'failed';
  if (steps.every((s) => s.status === 'done' || s.status === 'skipped')) return 'done';
  if (steps.some((s) => s.status === 'running')) return 'running';
  const next = steps.find((s) => s.status === 'pending');
  if (next?.kind === 'action' && !nextActionDecided) return 'waiting';
  // A step already tried (waiting out its retry backoff) means the task has started.
  return steps.some((s) => s.status === 'done' || s.status === 'skipped' || (s.attempts ?? 0) > 0) ? 'running' : 'planned';
}

/** How a failed read step should be treated. Pure, for the tests. */
export function classifyFailure(err: unknown): StepFailure {
  const e = err as { ambiguous?: boolean; status?: number | null; name?: string };
  if (e?.ambiguous) return 'ambiguous';
  if (e?.name === 'ToolRefused') return 'permanent';
  if (e?.status != null && e.status >= 400 && e.status < 500 && e.status !== 429) return 'permanent';
  return 'retryable';
}

/** The step outcome an action card's status means; null while the admin has not decided. Pure, for the tests. */
export function stepFromAction(actionStatus: string): 'done' | 'failed' | 'uncertain' | 'skipped' | null {
  switch (actionStatus) {
    case 'done': return 'done';
    case 'failed': return 'failed';
    case 'uncertain': return 'uncertain';
    case 'cancelled': return 'skipped';
    default: return null; // pending, running: not decided or not finished yet
  }
}

async function accountCtx(userId: number, marketplaceId: string): Promise<ToolContext> {
  const u = (await userRepository.findById(String(userId))) as Record<string, unknown> | null;
  if (!u?.['db_name'] || ![3, 4].includes(Number(u['user_type']))) throw new TaskRefused('That seller account cannot run tasks.');
  return { userId: String(userId), dbName: String(u['db_name']), marketplaceId };
}

async function loadSteps(taskId: number): Promise<StepRow[]> {
  const [rows] = await pool.query<RowDataPacket[]>('SELECT * FROM bmate_task_steps WHERE task_id = ? ORDER BY seq ASC', [taskId]);
  return rows as unknown as StepRow[];
}

export const bmateTaskService = {
  /**
   * Persists a task and all its steps, in order, before anything runs. Read steps must name a
   * read tool; action steps must point at a card of the same account and conversation.
   */
  async createTask(i: {
    conversationId: number; adminId: number; userId: number; marketplaceId: string;
    intent: string; title?: string; steps: TaskStepInput[];
  }): Promise<number> {
    if (!i.steps.length) throw new TaskRefused('A task needs at least one step.');
    for (const s of i.steps) {
      if (s.kind === 'read' && toolKind(s.tool) !== 'read') throw new TaskRefused(`${s.tool} is not a read tool.`);
      if (s.kind === 'compute' && !computeSteps.has(s.tool)) throw new TaskRefused(`${s.tool} is not a known task step.`);
      if (s.kind === 'action') {
        if (!s.action_id) throw new TaskRefused('An action step needs the card it waits for.');
        const [a] = await pool.query<RowDataPacket[]>('SELECT user_id, conversation_id, tool FROM bmate_actions WHERE id = ? LIMIT 1', [s.action_id]);
        const row = (a as RowDataPacket[])[0];
        if (!row || Number(row['user_id']) !== i.userId || Number(row['conversation_id']) !== i.conversationId || row['tool'] !== s.tool) {
          throw new TaskRefused(`Card ${s.action_id} is not a ${s.tool} card of this chat.`);
        }
      }
    }
    const now = nowSec();
    const [res] = await pool.query<ResultSetHeader>(
      `INSERT INTO bmate_tasks (conversation_id, admin_id, user_id, marketplace_id, intent, title, status, steps_total, steps_done, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, 'planned', ?, 0, ?, ?)`,
      [i.conversationId, i.adminId, i.userId, i.marketplaceId, i.intent.slice(0, 64), (i.title ?? i.intent).slice(0, 255), i.steps.length, now, now],
    );
    const taskId = res.insertId;
    let seq = 0;
    for (const s of i.steps) {
      await pool.query(
        `INSERT INTO bmate_task_steps (task_id, seq, kind, tool, args, action_id, status, attempts) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0)`,
        [taskId, ++seq, s.kind, s.tool, s.args ? JSON.stringify(s.args) : null, s.action_id ?? null],
      );
    }
    return taskId;
  },

  /** A task with its steps, only for its own account. */
  async getTask(taskId: number, userId: number): Promise<{ task: RowDataPacket; steps: StepRow[] }> {
    const [rows] = await pool.query<RowDataPacket[]>('SELECT * FROM bmate_tasks WHERE id = ? LIMIT 1', [taskId]);
    const task = (rows as RowDataPacket[])[0];
    if (!task || Number(task['user_id']) !== userId) throw new TaskRefused('That task was not found.');
    return { task, steps: await loadSteps(taskId) };
  },

  /**
   * The next step to run, claimed atomically, or null (nothing runnable: done, failed, waiting
   * for the admin, or another worker holds it). Steps run strictly in `seq` order.
   */
  async claimNextStep(taskId: number): Promise<StepRow | null> {
    const steps = await loadSteps(taskId);
    const next = steps.find((s) => s.status !== 'done' && s.status !== 'skipped');
    if (!next || next.status !== 'pending') return null;
    // A read waiting out its backoff is not due yet; a delayed job (or the sweep) comes back.
    if (next.not_before && next.not_before > nowSec()) return null;
    const [res] = await pool.query<ResultSetHeader>(
      `UPDATE bmate_task_steps SET status = 'running', attempts = attempts + 1, started_at = ? WHERE id = ? AND status = 'pending'`,
      [nowSec(), next.id],
    );
    return res.affectedRows ? { ...next, status: 'running', attempts: next.attempts + 1 } : null;
  },

  /**
   * Ends a running step. A read that failed for a passing reason, under the attempt limit, goes
   * back to pending with a backoff time (`not_before`); returns that time, or null. Only reads
   * are ever retried: an action or compute step may have had an effect.
   */
  async finishStep(step: StepRow, o: { status: 'done' | 'failed' | 'uncertain' | 'skipped'; failure?: StepFailure; result?: unknown }): Promise<number | null> {
    const retry = o.status === 'failed' && o.failure === 'retryable' && step.kind === 'read' && step.attempts < MAX_STEP_ATTEMPTS;
    const notBefore = retry ? nowSec() + retryDelaySeconds(step.attempts) : null;
    await pool.query(
      `UPDATE bmate_task_steps SET status = ?, failure = ?, result = ?, finished_at = ?, not_before = ? WHERE id = ? AND status = 'running'`,
      [retry ? 'pending' : o.status, o.failure ?? null, o.result === undefined ? null : JSON.stringify(o.result).slice(0, 60_000), retry ? null : nowSec(), notBefore, step.id],
    );
    return notBefore;
  },

  /** Recomputes and stores the task's status and progress. */
  async refreshTask(taskId: number): Promise<TaskStatus> {
    const [rows] = await pool.query<RowDataPacket[]>('SELECT status FROM bmate_tasks WHERE id = ? LIMIT 1', [taskId]);
    const current = String((rows as RowDataPacket[])[0]?.['status'] ?? 'planned') as TaskStatus;
    const steps = await loadSteps(taskId);
    const next = steps.find((s) => s.status === 'pending');
    let decided = true;
    if (next?.kind === 'action' && next.action_id) {
      const [a] = await pool.query<RowDataPacket[]>('SELECT status FROM bmate_actions WHERE id = ? LIMIT 1', [next.action_id]);
      decided = stepFromAction(String((a as RowDataPacket[])[0]?.['status'] ?? 'pending')) !== null;
    }
    const status = taskStatusOf(steps, current, decided);
    const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
    const finished = status === 'done' || status === 'failed' || status === 'cancelled';
    await pool.query(
      `UPDATE bmate_tasks SET status = ?, steps_done = ?, updated_at = ?, finished_at = ${finished ? 'COALESCE(finished_at, ?)' : 'NULL'} WHERE id = ? AND status <> 'cancelled'`,
      finished ? [status, done, nowSec(), nowSec(), taskId] : [status, done, nowSec(), taskId],
    );
    return status;
  },

  /** Cancels a task for its own account. Pending steps are cancelled; a running step is left to finish (it cannot be stopped safely). */
  async cancelTask(taskId: number, userId: number): Promise<void> {
    await this.getTask(taskId, userId);
    await pool.query(`UPDATE bmate_tasks SET status = 'cancelled', updated_at = ?, finished_at = ? WHERE id = ? AND status NOT IN ('done', 'failed', 'cancelled')`, [nowSec(), nowSec(), taskId]);
    await pool.query(`UPDATE bmate_task_steps SET status = 'cancelled' WHERE task_id = ? AND status = 'pending'`, [taskId]);
  },

  /**
   * One pass over a task: runs its runnable steps in order and stops at the first one that has
   * to wait (an undecided card) or that failed. Safe to call again at any time (a worker after a
   * restart, or two workers at once): claiming is atomic and every step is idempotent.
   */
  async processTask(taskId: number): Promise<TaskStatus> {
    const [rows] = await pool.query<RowDataPacket[]>('SELECT * FROM bmate_tasks WHERE id = ? LIMIT 1', [taskId]);
    const task = (rows as RowDataPacket[])[0];
    if (!task || task['status'] === 'cancelled' || task['status'] === 'done' || task['status'] === 'failed') return (task?.['status'] ?? 'failed') as TaskStatus;
    const ctx = await accountCtx(Number(task['user_id']), String(task['marketplace_id']));
    for (let guard = 0; guard < 100; guard++) {
      const step = await this.claimNextStep(taskId);
      if (!step) break;
      const started = Date.now();
      if (step.kind === 'action') {
        const [a] = await pool.query<RowDataPacket[]>('SELECT status, user_id, result FROM bmate_actions WHERE id = ? LIMIT 1', [step.action_id]);
        const card = (a as RowDataPacket[])[0];
        const mirrored = card && Number(card['user_id']) === Number(task['user_id']) ? stepFromAction(String(card['status'])) : 'failed';
        if (mirrored === null) {
          // The admin has not decided yet: give the claim back and wait.
          await pool.query(`UPDATE bmate_task_steps SET status = 'pending', attempts = attempts - 1, started_at = NULL WHERE id = ? AND status = 'running'`, [step.id]);
          break;
        }
        await this.finishStep(step, { status: mirrored, ...(mirrored === 'uncertain' ? { failure: 'ambiguous' as const } : {}), result: card?.['result'] ?? null });
      } else if (step.kind === 'compute') {
        // Never retried: it may have created cards before failing.
        try {
          const fn = computeSteps.get(step.tool);
          if (!fn) throw new TaskRefused(`Unknown task step ${step.tool}.`);
          const result = await fn(ctx, task, await loadSteps(taskId), step.args ? JSON.parse(step.args) as Record<string, unknown> : {});
          await this.finishStep(step, { status: 'done', result });
        } catch (err) {
          await this.finishStep(step, { status: 'failed', failure: 'permanent', result: { error: (err as Error).message } });
          await this.setError(taskId, (err as Error).message);
        }
      } else {
        // `optional` (a task-level flag, not a tool argument): when this read finally fails, the
        // task goes on without it and the result records it as unavailable.
        // Parsed inside a guard: a corrupt args row fails this step, not the whole job.
        let parsedArgs: Record<string, unknown>;
        try {
          parsedArgs = (step.args ? JSON.parse(step.args) : {}) as Record<string, unknown>;
        } catch {
          await this.finishStep(step, { status: 'failed', failure: 'permanent', result: { error: 'The step arguments could not be read.' } });
          await this.setError(taskId, `${step.tool}: the step arguments could not be read.`);
          const after = await this.refreshTask(taskId);
          if (after === 'failed' || after === 'done' || after === 'cancelled') return after;
          continue;
        }
        const { optional, ...args } = parsedArgs;
        try {
          const run = bmateReadTools[step.tool];
          if (!run) throw new TaskRefused(`Unknown read tool ${step.tool}.`);
          const result = await withTimeout(run(ctx, args), READ_STEP_TIMEOUT_MS);
          await this.finishStep(step, { status: 'done', result });
        } catch (err) {
          const failure = err instanceof TaskRefused ? 'permanent' : classifyFailure(err);
          const willRetry = failure === 'retryable' && step.attempts < MAX_STEP_ATTEMPTS;
          if (optional && !willRetry) {
            await this.finishStep(step, { status: 'skipped', failure, result: { unavailable: true, error: (err as Error).message } });
            logger.warn(`bmate-task: task=${taskId} optional step=${step.seq} ${step.tool} unavailable: ${(err as Error).message}`);
            const status = await this.refreshTask(taskId);
            if (status !== 'running' && status !== 'planned') return status;
            continue;
          }
          const notBefore = await this.finishStep(step, { status: 'failed', failure, result: { error: (err as Error).message } });
          if (notBefore) {
            // Not slept here: a delayed job comes back after the backoff, and if that job is
            // lost, the sweep re-queues the task (the step keeps its not_before either way).
            logger.info(`bmate-task: task=${taskId} step=${step.seq} ${step.tool} failed (attempt ${step.attempts}), retry in ${notBefore - nowSec()} s`);
            await this.refreshTask(taskId);
            await this.enqueue(Number(task['id']), Number(task['user_id']), `s${step.seq}a${step.attempts}`, (notBefore - nowSec()) * 1000);
            return 'running';
          }
          await this.setError(taskId, `${step.tool}: ${(err as Error).message}`);
        }
      }
      logger.info(`bmate-task: task=${taskId} step=${step.seq} tool=${step.tool} kind=${step.kind} attempt=${step.attempts} ms=${Date.now() - started}`);
      const status = await this.refreshTask(taskId);
      if (status === 'failed' || status === 'done' || status === 'cancelled') return status;
    }
    return this.refreshTask(taskId);
  },

  /**
   * Steps left `running` by a crash. A read goes back to `pending` (or fails after
   * MAX_STEP_ATTEMPTS); an action step becomes `uncertain` and is never re-run. Idempotent.
   */
  /** Records why a task stopped (shown in its status). */
  async setError(taskId: number, error: string): Promise<void> {
    await pool.query('UPDATE bmate_tasks SET error = ?, updated_at = ? WHERE id = ?', [error.slice(0, 2000), nowSec(), taskId]);
  },

  /**
   * Queues a task for the worker. The job carries only ids. `attempt` makes a later re-queue a
   * new job (BullMQ keeps finished jobs, so the same id would be ignored). A failed enqueue is
   * recorded and left to `requeueStalledTasks`; the task itself is already safe in the DB.
   */
  async enqueue(taskId: number, userId: number, attempt?: string, delayMs?: number): Promise<boolean> {
    try {
      await bmateTaskQueue.add('process-task', { taskId, userId }, {
        jobId: `bmate-task-${taskId}${attempt ? `-${attempt}` : ''}`,
        ...(delayMs && delayMs > 0 ? { delay: delayMs } : {}),
      });
      return true;
    } catch (err) {
      logger.warn(`bmate-task: task=${taskId} could not be queued: ${(err as Error).message}`);
      await this.setError(taskId, 'Could not be queued yet; it will be retried automatically.').catch(() => undefined);
      return false;
    }
  },

  /**
   * What the worker runs for one job. The database decides: the job's account must match the
   * task's, and a finished task is left alone. On the job's last attempt an unexpected error
   * fails the task, so it never stays "running" for ever.
   */
  async runJob(job: { taskId: number; userId: number }, lastAttempt: boolean): Promise<TaskStatus> {
    const [rows] = await pool.query<RowDataPacket[]>('SELECT * FROM bmate_tasks WHERE id = ? LIMIT 1', [job.taskId]);
    const task = (rows as RowDataPacket[])[0];
    if (!task) return 'failed';
    if (Number(task['user_id']) !== Number(job.userId)) {
      logger.error(`bmate-task: job for task=${job.taskId} named account ${job.userId}, task belongs to ${task['user_id']}; ignored`);
      return 'failed';
    }
    try {
      return await this.processTask(job.taskId);
    } catch (err) {
      if (lastAttempt) {
        await this.setError(job.taskId, (err as Error).message);
        await pool.query(`UPDATE bmate_tasks SET status = 'failed', updated_at = ?, finished_at = ? WHERE id = ? AND status IN ('planned', 'running')`, [nowSec(), nowSec(), job.taskId]);
      }
      throw err;
    }
  },

  /**
   * After the admin decided a card: moves on the task waiting for it, if any. Called once the
   * card's outcome is stored (Confirm runs it first, through runAction; this never runs it).
   *  - done / failed: the task leaves `waiting` (one conditional UPDATE, so a double call
   *    queues it once more at most, which is harmless) and is queued; the step then takes the
   *    card's outcome.
   *  - uncertain: the task stays waiting with a note. Nothing is replayed.
   *  - cancelled (refused or expired): the task is cancelled; it does not go on without it.
   * Only tasks of the same account and marketplace are touched. Never throws.
   */
  async onActionDecided(action: { id: number; user_id: number; marketplace_id: string }, outcome: 'done' | 'failed' | 'uncertain' | 'cancelled'): Promise<number[]> {
    try {
      const [rows] = await pool.query<RowDataPacket[]>(
        `SELECT s.task_id, t.user_id, t.marketplace_id, t.status FROM bmate_task_steps s JOIN bmate_tasks t ON t.id = s.task_id
          WHERE s.action_id = ? AND s.kind = 'action' AND s.status = 'pending'`,
        [action.id],
      );
      const moved: number[] = [];
      for (const r of rows as RowDataPacket[]) {
        const taskId = Number(r['task_id']);
        if (Number(r['user_id']) !== action.user_id || String(r['marketplace_id']) !== action.marketplace_id) continue;
        if (!['planned', 'running', 'waiting'].includes(String(r['status']))) continue;
        if (outcome === 'uncertain') {
          await this.setError(taskId, 'The change it waits for may or may not have reached Amazon. It is not run again; check it, then start a new task.');
          continue;
        }
        if (outcome === 'cancelled') {
          await pool.query(`UPDATE bmate_tasks SET status = 'cancelled', error = ?, updated_at = ?, finished_at = ? WHERE id = ? AND status IN ('planned', 'running', 'waiting')`,
            ['The card it waited for was cancelled or expired.', nowSec(), nowSec(), taskId]);
          await pool.query(`UPDATE bmate_task_steps SET status = 'cancelled' WHERE task_id = ? AND status = 'pending'`, [taskId]);
          moved.push(taskId);
          continue;
        }
        await pool.query(`UPDATE bmate_tasks SET status = 'running', updated_at = ? WHERE id = ? AND status = 'waiting'`, [nowSec(), taskId]);
        await this.enqueue(taskId, action.user_id, `a${action.id}`);
        moved.push(taskId);
      }
      return moved;
    } catch (err) {
      logger.warn(`bmate-task: resuming after card ${action.id} failed: ${(err as Error).message}`);
      return [];
    }
  },

  /** Planned or running tasks that stopped moving: queued again (bounded, deduped per 10 minutes). */
  async requeueStalledTasks(now = nowSec()): Promise<number> {
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, user_id FROM bmate_tasks WHERE status IN ('planned', 'running') AND updated_at < ? ORDER BY id LIMIT 50`,
      [now - STALLED_TASK_SECONDS],
    );
    let n = 0;
    for (const r of rows as RowDataPacket[]) {
      if (await this.enqueue(Number(r['id']), Number(r['user_id']), `r${Math.floor(now / STALLED_TASK_SECONDS)}`)) n++;
    }
    return n;
  },

  async recoverInterruptedSteps(now = nowSec()): Promise<number> {
    const cutoff = now - STALE_STEP_SECONDS;
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT id, task_id, kind, attempts FROM bmate_task_steps WHERE status = 'running' AND started_at < ? LIMIT 500`, [cutoff],
    );
    let n = 0;
    for (const r of rows as RowDataPacket[]) {
      // Only a read can safely run again; an action or compute step may have had an effect.
      const read = r['kind'] === 'read';
      const to = read ? (Number(r['attempts']) < MAX_STEP_ATTEMPTS ? 'pending' : 'failed') : 'uncertain';
      const [res] = await pool.query<ResultSetHeader>(
        `UPDATE bmate_task_steps SET status = ?, failure = ?, started_at = ${to === 'pending' ? 'NULL' : 'started_at'} WHERE id = ? AND status = 'running' AND started_at < ?`,
        [to, to === 'pending' ? null : read ? 'retryable' : 'ambiguous', r['id'], cutoff],
      );
      if (!res.affectedRows) continue;
      n++;
      await this.refreshTask(Number(r['task_id'])).catch(() => undefined);
    }
    return n;
  },
};
