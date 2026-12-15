/** A rule's last-run summary and next scheduled run (Rule Book, Alfresco Dec 2026). */
import { describe, expect, it } from 'vitest';
import {
  newRunTally, nextRuleRunAt, parseRunSummary, runSummaryOf, tallyLogStatus,
} from '../../utils/rule-run-summary.util.js';

const at = (iso: string): number => Math.floor(Date.parse(iso) / 1000);

describe('run tally', () => {
  it('counts applied and test changes, refusals apart, summaries not at all', () => {
    const t = newRunTally();
    for (const s of ['success', 'dry_run', 'failed', 'skipped']) tallyLogStatus(t, s);
    t.checked = 7;
    expect(runSummaryOf(t, 100, 'live')).toEqual({ at: 100, checked: 7, changed: 2, failed: 1, mode: 'live' });
  });

  it('keeps the reason only when nothing was checked', () => {
    const t = newRunTally();
    t.notes.push('No campaigns are picked in this rule, so it has nothing to check.');
    expect(runSummaryOf(t, 100, 'live').note).toMatch(/No campaigns/);
    t.checked = 1;
    expect(runSummaryOf(t, 100, 'live').note).toBeUndefined();
  });

  it('reads the stored JSON back, and nothing from junk', () => {
    expect(parseRunSummary('{"at":100,"checked":3,"changed":1,"failed":0,"mode":"dry_run"}'))
      .toEqual({ at: 100, checked: 3, changed: 1, failed: 0, mode: 'dry_run' });
    expect(parseRunSummary(null)).toBeNull();
    expect(parseRunSummary('not json')).toBeNull();
    expect(parseRunSummary('{"checked":3}')).toBeNull();
  });
});

describe('nextRuleRunAt', () => {
  const daily = { rule_status: 'ACTIVE', rule_mode: 'auto-run', schedule_type: 'daily' };

  it('is today at 12:mm UTC before the sweep, tomorrow after it', () => {
    expect(nextRuleRunAt(daily, at('2026-12-15T09:00:00Z'), 37)).toBe(at('2026-12-15T12:37:00Z'));
    expect(nextRuleRunAt(daily, at('2026-12-15T13:00:00Z'), 37)).toBe(at('2026-12-16T12:37:00Z'));
  });

  it('follows an every-7-days schedule from the last run', () => {
    const rule = { ...daily, schedule_type: 'custom_schedule', schedule_day: 7, schedule_day_name: 'days', previous_execution_time: at('2026-12-11T00:00:00Z') };
    expect(nextRuleRunAt(rule, at('2026-12-15T09:00:00Z'), 37)).toBe(at('2026-12-18T12:37:00Z'));
  });

  it('search-term rules run in the 06:mm harvesting sweep', () => {
    expect(nextRuleRunAt({ ...daily, rule_type: 'search_term' }, at('2026-12-15T09:00:00Z'), 5)).toBe(at('2026-12-16T06:05:00Z'));
  });

  it('none for a switched-off, manual or AI strategy rule', () => {
    const now = at('2026-12-15T09:00:00Z');
    expect(nextRuleRunAt({ ...daily, rule_status: 'INACTIVE' }, now, 0)).toBeNull();
    expect(nextRuleRunAt({ ...daily, rule_mode: 'manual' }, now, 0)).toBeNull();
    expect(nextRuleRunAt({ ...daily, rule_mode: 'AI_STRATEGY' }, now, 0)).toBeNull();
  });
});
