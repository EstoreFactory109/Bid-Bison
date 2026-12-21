/**
 * The weekly AI progress email: PDF attached, sent to NOTIFY_EMAILS, a no-op without them;
 * and its repeatable on the email-sequence queue (fixed jobId, default Monday 10:00 IST).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMail = vi.fn();
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: (...a: unknown[]) => sendMail(...a) }) },
}));

const totals = { accounts: 3, failed: 0, changes: 40, raised: 10, lowered: 30, worked: 12, flat: 5, worse: 2, hurt: ['Ann (USA): raising bids hurt against the comparison group'],
  judged: { lowered: { worked: 7, flat: 2, worse: 3 }, raised: { worked: 0, flat: 0, worse: 0 } } };

async function loadMail(notify: string) {
  vi.resetModules();
  process.env['NOTIFY_EMAILS'] = notify;
  process.env['SUPPORT_EMAIL'] = 'no-reply@bidbison.com';
  return import('../../services/mail.service.js');
}

beforeEach(() => {
  sendMail.mockReset();
  sendMail.mockResolvedValue({ messageId: 'm1' });
});

describe('sendAiProgressReport', () => {
  it('sends the summary and the PDF to every team inbox', async () => {
    const mail = await loadMail('ops@bidbison.com,sales@bidbison.com');
    const pdf = Buffer.from('%PDF-1.3 test');
    await mail.sendAiProgressReport({ from: '2026-11-09', to: '2026-11-15', totals, engineChanges: ['2026-11-12: Cautious cuts'], pdf });
    expect(sendMail).toHaveBeenCalledTimes(1);
    const m = sendMail.mock.calls[0]![0];
    expect(m.to).toEqual(['ops@bidbison.com', 'sales@bidbison.com']);
    // The PDF, then the eStore Factory logo the header shows (inline, added by send()).
    expect(m.attachments).toEqual([
      { filename: 'ai-progress-2026-11-09-to-2026-11-15.pdf', content: pdf, contentType: 'application/pdf' },
      expect.objectContaining({ cid: 'esf-logo@estorefactory', contentDisposition: 'inline' }),
    ]);
    expect(m.subject).toContain('40 changes');
    expect(m.html).toContain('raising bids hurt');
    // Verdicts that landed this week, not the (always measuring) changes made this week.
    expect(m.html).toContain('Bids lowered: <strong style="color:#166534;">7 worked</strong>, 2 no real change');
    expect(m.html).toContain('(58% worked)');
    expect(m.html).toContain('Bids raised: none judged this week');
    expect(m.html).toContain('not only this week');
    expect(m.subject).toContain('judged this week 7 worked, 3 worse');
    expect(m.html).toContain('Cautious cuts');
    expect(`${m.subject}${m.html}`).not.toContain('—');
    expect(mail.teamRecipients()).toEqual(['ops@bidbison.com', 'sales@bidbison.com']);
  });

  it('is a no-op without NOTIFY_EMAILS', async () => {
    const mail = await loadMail('');
    await mail.sendAiProgressReport({ from: 'a', to: 'b', totals, engineChanges: [], pdf: Buffer.from('x') });
    expect(sendMail).not.toHaveBeenCalled();
    expect(mail.teamRecipients()).toEqual([]);
  });
});

describe('scheduleAiWeeklyProgress', () => {
  it('registers one repeatable with a fixed jobId and the default Monday 10:00 IST', async () => {
    vi.resetModules();
    delete process.env['AI_PROGRESS_CRON'];
    delete process.env['AI_PROGRESS_TZ'];
    const { emailSequenceQueue } = await import('../../queues/email-sequence.queue.js');
    vi.mocked(emailSequenceQueue.add).mockResolvedValue({ id: 'x' } as never);
    const { scheduleAiWeeklyProgress } = await import('../../services/scheduler.service.js');
    await scheduleAiWeeklyProgress();
    expect(emailSequenceQueue.add).toHaveBeenCalledWith(
      'ai-weekly-progress',
      { type: 'ai-weekly-progress', userId: '0', email: '', name: '' },
      { jobId: 'ai-weekly-progress', repeat: { pattern: '0 10 * * 1', tz: 'Asia/Kolkata' } },
    );
  // resetModules re-imports the whole scheduler graph: ~2 s alone, over 10 s in the full parallel run.
  }, 30_000);
});
