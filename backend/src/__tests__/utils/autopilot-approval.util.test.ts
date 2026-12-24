import { describe, it, expect } from 'vitest';
import {
  REMIND_AFTER_DAYS, approvalOf, budgetWaitingOf, planAwaitsApproval, planApprovalNotice, reminderDue,
} from '../../utils/autopilot-approval.util.js';

const DAY = 86_400;

describe('planAwaitsApproval', () => {
  it('is true only for Ask me first, not paused, newest plan staged', () => {
    expect(planAwaitsApproval({ mode: 'suggest', paused_at: null }, { status: 'staged' })).toBe(true);
    expect(planAwaitsApproval({ mode: 'auto', paused_at: null }, { status: 'staged' })).toBe(false);
    expect(planAwaitsApproval({ mode: 'suggest', paused_at: 1 }, { status: 'staged' })).toBe(false);
    expect(planAwaitsApproval({ mode: 'suggest', paused_at: null }, { status: 'applied' })).toBe(false);
    expect(planAwaitsApproval(null, { status: 'staged' })).toBe(false);
    expect(planAwaitsApproval({ mode: 'suggest', paused_at: null }, null)).toBe(false);
  });
});

describe('budgetWaitingOf', () => {
  const detail = { asks: true, action: 'floor' as const, month: '2026-12', message: 'Waiting for your OK' };
  it('reads this month\'s open question while the pacer asks', () => {
    expect(budgetWaitingOf(true, detail, '2026-12')).toEqual({ action: 'floor', message: 'Waiting for your OK' });
  });
  it('is null when the pacer does not ask, the line asked nothing, or it is an old month', () => {
    expect(budgetWaitingOf(false, detail, '2026-12')).toBeNull();
    expect(budgetWaitingOf(true, { ...detail, asks: false }, '2026-12')).toBeNull();
    expect(budgetWaitingOf(true, detail, '2027-01')).toBeNull();
    expect(budgetWaitingOf(true, null, '2026-12')).toBeNull();
  });
});

describe('approvalOf', () => {
  it('is null when nothing waits', () => {
    expect(approvalOf(null, null)).toBeNull();
    expect(approvalOf({ id: 1, campaigns: 3, since: 0 }, null)).toEqual({ plan: { id: 1, campaigns: 3, since: 0 }, budget: null });
  });
});

describe('reminderDue', () => {
  const plan = { id: 7, campaigns: 4, since: 1_000_000 };
  it('waits REMIND_AFTER_DAYS, then fires once', () => {
    expect(reminderDue(plan, plan.since + (REMIND_AFTER_DAYS * DAY) - 1, false)).toBe(false);
    expect(reminderDue(plan, plan.since + REMIND_AFTER_DAYS * DAY, false)).toBe(true);
    expect(reminderDue(plan, plan.since + 10 * DAY, true)).toBe(false);
  });
});

describe('planApprovalNotice', () => {
  it('names the campaigns, the marketplace and how long it waited, with no em dash', () => {
    const ready = planApprovalNotice('ready', 12, 'Amazon.com', 0, 0);
    const reminder = planApprovalNotice('reminder', 1, 'Amazon.co.uk', 5 * DAY, 0);
    expect(ready.subject).toContain('Amazon.com');
    expect(ready.paragraphs.join(' ')).toContain('12 campaigns');
    expect(reminder.paragraphs.join(' ')).toContain('1 campaign on Amazon.co.uk');
    expect(reminder.paragraphs.join(' ')).toContain('5 days');
    expect(planApprovalNotice('ready', null, 'Amazon.de', 0, 0).paragraphs[0]).toContain('your campaigns');
    for (const n of [ready, reminder]) expect(JSON.stringify(n)).not.toContain('—');
  });
});
