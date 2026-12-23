import { describe, it, expect, vi, beforeEach } from 'vitest';

const repo = vi.hoisted(() => ({
  listEnabled: vi.fn(), claimSlot: vi.fn(), markSent: vi.fn(), markFailed: vi.fn(), markManual: vi.fn(),
  find: vi.fn(), listForUser: vi.fn(), countForUser: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(),
}));
vi.mock('../../repositories/scheduled-report.repository.js', () => ({ scheduledReportRepository: repo }));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById: vi.fn(async () => ({ db_name: 'esf_db_x', name: 'Rohit', seller_name: 'Acme', status: 1 })) } }));
const pdf = vi.hoisted(() => vi.fn());
const deck = vi.hoisted(() => vi.fn());
vi.mock('../../services/ppc-audit.service.js', () => ({ ppcAuditPdfForUser: pdf }));
vi.mock('../../services/ppc-audit-deck.service.js', () => ({ ppcAuditDeckForUser: deck }));
const mail = vi.hoisted(() => vi.fn());
vi.mock('../../services/mail.service.js', () => ({ sendScheduledReportEmail: mail }));

import { scheduledReportService } from '../../services/scheduled-report.service.js';

const NOW = Date.parse('2026-12-14T08:10:00Z');
const row = (over: Record<string, unknown> = {}) => ({
  id: 1, user_id: 7, marketplace_id: 'ATVPDKIKX0DER', name: 'Monday', kind: 'pdf', cadence: 'weekly', weekday: 1, day_of_month: null,
  send_hour: 8, timezone: 'UTC', period_days: 7, recipients: ['a@b.com'], enabled: true, created_by: 1,
  created_at: Date.parse('2026-12-01T00:00:00Z') / 1000, last_sent_at: null, last_status: null, last_error: null, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  pdf.mockResolvedValue(Buffer.from('pdf'));
  deck.mockResolvedValue(Buffer.from('pptx'));
  repo.claimSlot.mockResolvedValue(true);
  for (const k of ['markSent', 'markFailed', 'markManual'] as const) repo[k].mockResolvedValue(undefined);
});

describe('scheduledReportService.runDue', () => {
  it('sends a due PDF report for the last 7 full days and records it', async () => {
    repo.listEnabled.mockResolvedValue([row()]);
    expect(await scheduledReportService.runDue(NOW)).toBe(1);
    expect(pdf).toHaveBeenCalledWith('7', 'ATVPDKIKX0DER', { from: '2026-12-07', to: '2026-12-13' });
    expect(mail).toHaveBeenCalledWith(expect.objectContaining({ to: ['a@b.com'], account: 'Acme', attachment: expect.objectContaining({ filename: 'ppc-audit_2026-12-07_to_2026-12-13.pdf' }) }));
    expect(repo.claimSlot).toHaveBeenCalledWith(1, Date.parse('2026-12-14T08:00:00Z'), NOW);
    expect(repo.markSent).toHaveBeenCalledWith(1);
  });

  it('uses the deck builder and a .pptx name for a deck report', async () => {
    repo.listEnabled.mockResolvedValue([row({ kind: 'deck' })]);
    await scheduledReportService.runDue(NOW);
    expect(deck).toHaveBeenCalled();
    expect(mail.mock.calls[0]![0].attachment.filename).toMatch(/\.pptx$/);
  });

  it('skips a report that is not due and one whose slot another sweep claimed', async () => {
    repo.listEnabled.mockResolvedValue([row({ last_sent_at: Date.parse('2026-12-14T08:05:00Z') / 1000 }), row({ id: 2 })]);
    repo.claimSlot.mockResolvedValue(false);
    expect(await scheduledReportService.runDue(NOW)).toBe(0);
    expect(mail).not.toHaveBeenCalled();
    expect(repo.claimSlot).toHaveBeenCalledTimes(1);
  });

  it('records a failure and carries on with the next report', async () => {
    repo.listEnabled.mockResolvedValue([row(), row({ id: 2 })]);
    pdf.mockRejectedValueOnce(new Error('db down')).mockResolvedValueOnce(Buffer.from('pdf'));
    expect(await scheduledReportService.runDue(NOW)).toBe(1);
    expect(repo.markFailed).toHaveBeenCalledWith(1, expect.any(String));
    expect(repo.markSent).toHaveBeenCalledWith(2);
  });

  it('a build with no data is a failure, not an empty mail', async () => {
    repo.listEnabled.mockResolvedValue([row()]);
    pdf.mockResolvedValue(null);
    expect(await scheduledReportService.runDue(NOW)).toBe(0);
    expect(mail).not.toHaveBeenCalled();
    expect(repo.markFailed).toHaveBeenCalled();
  });
});

describe('scheduledReportService CRUD', () => {
  it('refuses a bad body with a 400 and an eleventh schedule', async () => {
    await expect(scheduledReportService.create(7, 1, { marketplace_id: 'ATVPDKIKX0DER', recipients: [] })).rejects.toMatchObject({ status: 400 });
    repo.countForUser.mockResolvedValue(10);
    await expect(scheduledReportService.create(7, 1, { marketplace_id: 'ATVPDKIKX0DER', recipients: ['a@b.com'] })).rejects.toMatchObject({ status: 400 });
  });
  it('sendNow reports a missing schedule as 404 and does not move the schedule', async () => {
    repo.find.mockResolvedValue(null);
    await expect(scheduledReportService.sendNow(7, 9)).rejects.toMatchObject({ status: 404 });
    repo.find.mockResolvedValue(row());
    await scheduledReportService.sendNow(7, 1);
    expect(repo.markManual).toHaveBeenCalledWith(1, true, null);
    expect(repo.markSent).not.toHaveBeenCalled();
  });
});
