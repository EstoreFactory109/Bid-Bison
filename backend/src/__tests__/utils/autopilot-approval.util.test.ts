import { describe, it, expect } from 'vitest';
import {
  APPROVAL_EMAIL_STOP_DAYS, approvalEmailDue, planAwaitsApproval, planApprovalNotice, whileWaitingText,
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

describe('approvalEmailDue', () => {
  const start = 1_000_000;
  it('emails every plan for the first two weeks of waiting, then stops', () => {
    expect(approvalEmailDue(start, start)).toBe(true);
    expect(approvalEmailDue(start, start + 7 * DAY)).toBe(true);
    expect(approvalEmailDue(start, start + APPROVAL_EMAIL_STOP_DAYS * DAY - 1)).toBe(true);
    expect(approvalEmailDue(start, start + APPROVAL_EMAIL_STOP_DAYS * DAY)).toBe(false);
    expect(approvalEmailDue(start, start + 30 * DAY)).toBe(false);
  });
  it('an unknown start (first plan, unreadable diary) is emailed', () => {
    expect(approvalEmailDue(null, start)).toBe(true);
  });
});

describe('whileWaitingText', () => {
  it('names only what is switched on, and says nothing is raised', () => {
    const all = whileWaitingText({ guarded: 12, blocks: true, cap: true });
    expect(all).toContain('12 campaigns');
    expect(all).toContain('blocks search terms');
    expect(all).toContain('monthly budget');
    expect(all).toContain('raises no bids');
    const one = whileWaitingText({ guarded: 0, blocks: false, cap: true });
    expect(one).toBe('Until you approve it, Autopilot only keeps your monthly budget. It raises no bids.');
  });
  it('nothing switched on says nothing changes', () => {
    expect(whileWaitingText({ guarded: 0, blocks: false, cap: false })).toBe('Nothing changes on Amazon until you approve it.');
    expect(whileWaitingText(null)).toBe('Nothing changes on Amazon until you approve it.');
  });
});

describe('planApprovalNotice', () => {
  it('names the campaigns, the marketplace and what runs meanwhile, with no em dash', () => {
    const n = planApprovalNotice(12, 'Amazon.com', { guarded: 10, blocks: true, cap: false });
    expect(n.subject).toContain('Amazon.com');
    expect(n.paragraphs.join(' ')).toContain('12 campaigns');
    expect(n.paragraphs.join(' ')).toContain('10 campaigns');
    expect(planApprovalNotice(null, 'Amazon.de', null).paragraphs[0]).toContain('your campaigns');
    expect(JSON.stringify(n)).not.toContain('—');
  });
});
