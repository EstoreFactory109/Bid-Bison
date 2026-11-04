/**
 * Keyword ideas for many products at once (B Mate `keyword_ideas` with all products, or more
 * than KEYWORD_SYNC_GROUPS groups of similar products). One read step per product group (one
 * Amazon call and one AI call each, retried like any read), then a compute step that posts the
 * summary in the chat. Each group's full picks stay in its step result; `keyword_ideas` with
 * `task_id` and `group` reads them back for the campaign cards.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { bmateTaskService, registerComputeStep, TaskRefused, type StepRow } from './bmate-task.service.js';
import { logger } from '../utils/logger.js';

export const KEYWORD_INTENT = 'keyword_research';
/** Groups researched in one task (the biggest first); the rest are named, not researched. */
export const MAX_TASK_GROUPS = 40;
/** Up to this many groups are answered in the chat turn itself. */
export const KEYWORD_SYNC_GROUPS = 3;
/** Picks shown per group in the chat summary (all of them are kept in the step). */
const SHOWN_PER_GROUP = 8;

const nowSec = () => Math.floor(Date.now() / 1000);
type Row = Record<string, unknown>;

export interface GroupResult {
  group: number;
  name: string;
  asins: string[];
  picks: Array<{ keyword: string; match_type: string; bid: number; from: string }>;
  unavailable?: boolean;
}

/** The chat message for a finished keyword task. Pure, for the tests. */
export function keywordTaskSummary(groups: GroupResult[], totalProducts: number, notResearched: number, money: (n: number) => string): string {
  const done = groups.filter((g) => !g.unavailable);
  const lines: string[] = [
    `Keyword ideas are ready for ${totalProducts} product(s) in ${groups.length} group(s) of similar products.`,
  ];
  if (notResearched) lines.push(`${notResearched} smaller group(s) were not looked at in this run.`);
  for (const g of groups) {
    lines.push('', `**Group ${g.group}: ${g.name}** (${g.asins.length} product${g.asins.length === 1 ? '' : 's'})`);
    if (g.unavailable) { lines.push('- Keywords could not be fetched for this group.'); continue; }
    if (!g.picks.length) { lines.push('- No keywords worth adding were found.'); continue; }
    for (const p of g.picks.slice(0, SHOWN_PER_GROUP)) lines.push(`- "${p.keyword}" ${p.match_type.toLowerCase()} ${money(p.bid)}`);
    if (g.picks.length > SHOWN_PER_GROUP) lines.push(`- and ${g.picks.length - SHOWN_PER_GROUP} more`);
  }
  lines.push(
    '',
    done.length
      ? 'Next: an automatic campaign for all the products finds more search terms by itself. For manual campaigns, say which groups to set up (one campaign per group); nothing is created without your Confirm.'
      : 'Nothing could be fetched. Try again later.',
  );
  return lines.join('\n');
}

function parse(s: StepRow): Row | null {
  if (s.status !== 'done' || !s.result) return null;
  try { return JSON.parse(String(s.result)) as Row; } catch { return null; }
}

/** One group's result as stored by its read step. */
export function groupOfStep(s: StepRow): GroupResult {
  const args = (s.args ? JSON.parse(s.args) : {}) as Row;
  const r = parse(s);
  // The step stores keyword_ideas' answer, whose list is `keywords` (older shape: `picks`).
  const picks = ((r?.['keywords'] ?? r?.['picks']) as Row[] | undefined ?? []).map((p) => ({
    keyword: String(p['keyword']), match_type: String(p['match_type']), bid: Number(p['bid'] ?? p['suggested_bid'] ?? 0), from: String(p['from'] ?? p['source'] ?? ''),
  }));
  return {
    group: s.seq, name: String(args['group_name'] ?? `Group ${s.seq}`),
    asins: ((args['asins'] as string[] | undefined) ?? []).map(String),
    picks, ...(r ? {} : { unavailable: true }),
  };
}

registerComputeStep(KEYWORD_INTENT, async (_ctx, task, steps, args) => {
  const reads = steps.filter((s) => s.kind === 'read').sort((a, b) => a.seq - b.seq);
  const groups = reads.map(groupOfStep);
  const { currencySymbolFor } = await import('../utils/marketplace.data.js');
  const sym = currencySymbolFor(String(task['marketplace_id']));
  const text = keywordTaskSummary(groups, Number(args['total_products'] ?? 0), Number(args['not_researched'] ?? 0), (n) => `${sym}${n.toFixed(2)}`);
  await pool.query('UPDATE bmate_tasks SET summary = ?, updated_at = ? WHERE id = ?', [text, nowSec(), task['id']]);
  await pool.query(
    `INSERT INTO bmate_messages (conversation_id, role, content, tool_calls, tool_call_id, created_at) VALUES (?, 'assistant', ?, NULL, NULL, ?)`,
    [task['conversation_id'], text, nowSec()],
  );
  await pool.query('UPDATE bmate_conversations SET updated_at = ? WHERE id = ?', [nowSec(), task['conversation_id']]);
  return { groups: groups.map((g) => ({ group: g.group, name: g.name, products: g.asins.length, picks: g.picks.length, unavailable: !!g.unavailable })) };
});

export const bmateKeywordTaskService = {
  async start(i: {
    conversationId: number; adminId: number; userId: number; marketplaceId: string;
    groups: Array<{ name: string; asins: string[] }>; deferQueue?: boolean;
  }): Promise<{ task_id: number; status: 'queued' | 'planned'; groups: number; not_researched: number }> {
    const [conv] = await pool.query<RowDataPacket[]>('SELECT user_id, marketplace_id FROM bmate_conversations WHERE id = ? LIMIT 1', [i.conversationId]);
    const c = (conv as RowDataPacket[])[0];
    if (!c || Number(c['user_id']) !== i.userId || String(c['marketplace_id']) !== i.marketplaceId) throw new TaskRefused('That conversation was not found for this account.');
    const sorted = [...i.groups].sort((a, b) => b.asins.length - a.asins.length);
    const run = sorted.slice(0, MAX_TASK_GROUPS);
    const total = i.groups.reduce((n, g) => n + g.asins.length, 0);
    const taskId = await bmateTaskService.createTask({
      conversationId: i.conversationId, adminId: i.adminId, userId: i.userId, marketplaceId: i.marketplaceId,
      intent: KEYWORD_INTENT, title: `Keyword ideas for ${total} products`,
      steps: [
        // A group that fails is named in the summary instead of failing the whole task.
        ...run.map((g) => ({ kind: 'read' as const, tool: 'keyword_ideas', args: { asins: g.asins, group_name: g.name, as_one_group: true, optional: true } })),
        { kind: 'compute' as const, tool: KEYWORD_INTENT, args: { total_products: total, not_researched: sorted.length - run.length } },
      ],
    });
    const queued = i.deferQueue ? false : await bmateTaskService.enqueue(taskId, i.userId);
    logger.info(`bmate-task: keyword task=${taskId} groups=${run.length}/${sorted.length} products=${total} admin=${i.adminId} user=${i.userId} queued=${queued}`);
    return { task_id: taskId, status: queued ? 'queued' : 'planned', groups: run.length, not_researched: sorted.length - run.length };
  },

  /** One group of a finished keyword task (own account only). */
  async group(taskId: number, userId: number, group: number): Promise<GroupResult> {
    const { task, steps } = await bmateTaskService.getTask(taskId, userId);
    if (task['intent'] !== KEYWORD_INTENT) throw new TaskRefused('That task is not a keyword task.');
    const s = steps.find((x) => x.seq === group && x.kind === 'read');
    if (!s) throw new TaskRefused(`Group ${group} is not in that task.`);
    if (s.status !== 'done') throw new TaskRefused(`Group ${group} is not ready (${s.status}).`);
    return groupOfStep(s);
  },
};
