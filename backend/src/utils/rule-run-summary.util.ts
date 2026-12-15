/**
 * rule-run-summary.util.ts — what a Rule Book rule did on its last run, and when it runs next.
 * Pure.
 *
 * WHY. A rule writes a log row only for a change, so a rule whose conditions matched nothing (or
 * that had nothing to check) left no trace at all: Alfresco (Dec 2026) had five rules on, an
 * empty Action Log and no way to tell whether they ran. Every run now leaves a summary on its
 * master row (`master_rule_data.last_run_summary`): how many things it checked, how many it
 * changed, how many changes Amazon refused, and a note when it had nothing to check.
 */
import { isRuleDueToday, type RuleScheduleConfig } from './rule-schedule.util.js';

export interface RuleRunSummary {
  /** Unix seconds the run finished. */
  at: number;
  /** Keywords, targets, campaigns, portfolios or products the rule's conditions were checked on. */
  checked: number;
  /** Changes made (or, in a test run, that would be made). */
  changed: number;
  /** Changes Amazon refused or that could not be sent. */
  failed: number;
  /** 'live' or 'dry_run' (a test run). */
  mode: string;
  /** Why the rule had nothing to check, in plain words. */
  note?: string;
}

/** A tally one run fills in, shared by the rule's sub-rules. */
export interface RuleRunTally {
  checked: number;
  changed: number;
  failed: number;
  notes: string[];
}

export const newRunTally = (): RuleRunTally => ({ checked: 0, changed: 0, failed: 0, notes: [] });

/** One log row's effect on the tally: 'success' / 'dry_run' = a change, 'failed' = refused; anything else (a stock rule's summary, a pending pause) neither. */
export function tallyLogStatus(t: RuleRunTally, status: string): void {
  if (status === 'success' || status === 'dry_run') t.changed++;
  else if (status === 'failed') t.failed++;
}

/** The note shown when nothing was checked: the first one a sub-rule gave, only then. */
export function runSummaryOf(t: RuleRunTally, at: number, mode: string): RuleRunSummary {
  const out: RuleRunSummary = { at, checked: t.checked, changed: t.changed, failed: t.failed, mode };
  if (t.checked === 0 && t.notes.length) out.note = t.notes[0];
  return out;
}

/** The stored JSON back as a summary; null when missing or unreadable. */
export function parseRunSummary(raw: unknown): RuleRunSummary | null {
  let v: unknown = raw;
  if (typeof raw === 'string') {
    try { v = JSON.parse(raw); } catch { return null; }
  }
  if (!v || typeof v !== 'object') return null;
  const o = v as Record<string, unknown>;
  const at = Number(o['at']);
  if (!Number.isFinite(at) || at <= 0) return null;
  const n = (x: unknown): number => (Number.isFinite(Number(x)) ? Number(x) : 0);
  return {
    at,
    checked: n(o['checked']),
    changed: n(o['changed']),
    failed: n(o['failed']),
    mode: String(o['mode'] ?? 'live'),
    ...(typeof o['note'] === 'string' && o['note'] ? { note: o['note'] } : {}),
  };
}

const DAY_SEC = 86_400;
const ymdOf = (unixSec: number): string => new Date(unixSec * 1000).toISOString().slice(0, 10);

/** UTC hour of the daily sweep that runs a rule (scheduler.service.ts `jobSpecsFor`, pinned to UTC). */
export const RULE_SWEEP_HOUR_UTC = 12;
/** Search-term rules are run by the keyword-harvesting sweep instead. */
export const HARVEST_SWEEP_HOUR_UTC = 6;

/**
 * Unix seconds of the rule's next scheduled run, or null when no sweep will run it (switched off,
 * a manual rule, or an AI strategy, whose 48-hour check is account-wide). The sweep runs at
 * HH:`minute` UTC (the account's jittered minute, `campaignReportRuleMinute`); the rule runs on the
 * first such slot after now on a day its schedule makes due (`isRuleDueToday`, the workers' test).
 */
export function nextRuleRunAt(
  rule: RuleScheduleConfig & { rule_status?: unknown; rule_mode?: unknown; rule_type?: unknown },
  nowSec: number,
  minute: number,
): number | null {
  if (String(rule.rule_status ?? '') !== 'ACTIVE') return null;
  const mode = String(rule.rule_mode ?? '');
  if (mode === 'manual' || mode === 'AI_STRATEGY') return null;
  const hour = String(rule.rule_type ?? '') === 'search_term' ? HARVEST_SWEEP_HOUR_UTC : RULE_SWEEP_HOUR_UTC;
  const todayMidnight = Math.floor(nowSec / DAY_SEC) * DAY_SEC;
  const slot = hour * 3600 + minute * 60;
  for (let i = 0; i <= 732; i++) {
    const at = todayMidnight + i * DAY_SEC + slot;
    if (at <= nowSec) continue;
    if (isRuleDueToday(rule, ymdOf(at)).due) return at;
  }
  return null;
}
