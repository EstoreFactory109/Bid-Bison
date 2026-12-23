/**
 * Scheduled reports (Aakaar list #93): a saved "send this account's PPC audit, as a PDF or a
 * slide deck, to these addresses every Monday" (main-DB `scheduled_reports`). An hourly sweep
 * (email-sequence job `scheduled-reports-sweep`) sends the ones that are due; the audit itself is
 * the same build as the dashboard button (services/ppc-audit.service.ts), so a report mailed at
 * 08:00 and one downloaded at 08:05 agree. Staff only while the audit is (4.7f-0).
 */
import { scheduledReportRepository, type ScheduledReportRow } from '../repositories/scheduled-report.repository.js';
import { userRepository } from '../repositories/user.repository.js';
import { ppcAuditPdfForUser } from './ppc-audit.service.js';
import { ppcAuditDeckForUser } from './ppc-audit-deck.service.js';
import { sendScheduledReportEmail } from './mail.service.js';
import { agencyBrandingService } from './agency-branding.service.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { clientErrorMessage } from '../utils/client-error.util.js';
import { logger } from '../utils/logger.js';
import {
  describeSchedule, dueSlot, normalizeScheduleInput, periodFor, type ScheduleInput,
} from '../utils/scheduled-report.util.js';

/** Schedules one account may have (a runaway client cannot queue hundreds of audits). */
export const MAX_SCHEDULES_PER_ACCOUNT = 10;

export class ScheduledReportError extends Error {
  constructor(message: string, readonly status: number = 400) { super(message); }
}

export interface ScheduledReportView extends ScheduledReportRow {
  description: string;
}

const view = (r: ScheduledReportRow): ScheduledReportView => ({ ...r, description: describeSchedule(r) });

/** Builds and mails one report. Throws when the audit cannot be built or the mail is refused. */
async function deliver(r: ScheduledReportRow, nowMs: number): Promise<void> {
  const user = await userRepository.findById(String(r.user_id));
  if (!user?.db_name || Number((user as { status?: unknown }).status) === 0) throw new Error('The account no longer exists.');
  const per = periodFor(nowMs, r.timezone, r.period_days);
  const attachment = r.kind === 'deck'
    ? { content: await ppcAuditDeckForUser(String(r.user_id), r.marketplace_id, per), ext: 'pptx', type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' }
    : { content: await ppcAuditPdfForUser(String(r.user_id), r.marketplace_id, per), ext: 'pdf', type: 'application/pdf' };
  if (!attachment.content) throw new Error('There is no data for this account yet.');
  const account = String((user as { seller_name?: unknown }).seller_name || user.name || '');
  const brand = await agencyBrandingService.forAccount(String(r.user_id));
  await sendScheduledReportEmail({
    brand: brand ? { name: brand.name, primary: brand.primary, accent: brand.accent } : null,
    to: r.recipients,
    account,
    marketplace: getMarketplaceById(r.marketplace_id)?.name ?? r.marketplace_id,
    name: r.name,
    period: per,
    schedule: describeSchedule(r),
    kindLabel: r.kind === 'deck' ? 'slide deck' : 'PDF',
    attachment: { filename: `ppc-audit_${per.from}_to_${per.to}.${attachment.ext}`, content: attachment.content, contentType: attachment.type },
  });
}

export const scheduledReportService = {
  async list(userId: number): Promise<ScheduledReportView[]> {
    return (await scheduledReportRepository.listForUser(userId)).map(view);
  },

  async create(userId: number, createdBy: number | null, body: unknown): Promise<ScheduledReportView> {
    const parsed = normalizeScheduleInput(body);
    if ('error' in parsed) throw new ScheduledReportError(parsed.error);
    if (await scheduledReportRepository.countForUser(userId) >= MAX_SCHEDULES_PER_ACCOUNT) {
      throw new ScheduledReportError(`An account can have at most ${MAX_SCHEDULES_PER_ACCOUNT} scheduled reports.`);
    }
    const id = await scheduledReportRepository.create(userId, createdBy, parsed.value);
    const row = await scheduledReportRepository.find(userId, id);
    if (!row) throw new ScheduledReportError('The report could not be saved.', 500);
    return view(row);
  },

  async update(userId: number, id: number, body: unknown): Promise<ScheduledReportView> {
    const current = await scheduledReportRepository.find(userId, id);
    if (!current) throw new ScheduledReportError('That scheduled report was not found.', 404);
    const parsed = normalizeScheduleInput(body, current as ScheduleInput);
    if ('error' in parsed) throw new ScheduledReportError(parsed.error);
    await scheduledReportRepository.update(userId, id, parsed.value);
    const row = await scheduledReportRepository.find(userId, id);
    if (!row) throw new ScheduledReportError('That scheduled report was not found.', 404);
    return view(row);
  },

  async remove(userId: number, id: number): Promise<void> {
    if (!(await scheduledReportRepository.remove(userId, id))) throw new ScheduledReportError('That scheduled report was not found.', 404);
  },

  /** Sends one now, for a test. The schedule is untouched (the next slot still sends). */
  async sendNow(userId: number, id: number): Promise<void> {
    const row = await scheduledReportRepository.find(userId, id);
    if (!row) throw new ScheduledReportError('That scheduled report was not found.', 404);
    try {
      await deliver(row, Date.now());
      await scheduledReportRepository.markManual(id, true, null);
    } catch (err) {
      const message = clientErrorMessage(err, 'The report could not be sent.');
      await scheduledReportRepository.markManual(id, false, message).catch(() => undefined);
      logger.warn(`scheduled-report: send now of ${id} failed: ${err instanceof Error ? err.message : String(err)}`);
      throw new ScheduledReportError(message, 502);
    }
  },

  /**
   * The hourly sweep: every switched-on report whose slot has come and not been sent. One at a
   * time (an audit of a large account takes about a minute). A failure is recorded on the row and
   * tried again next hour, up to MAX_ATTEMPTS for that slot. Returns how many were sent.
   */
  async runDue(nowMs: number = Date.now()): Promise<number> {
    let sent = 0;
    for (const r of await scheduledReportRepository.listEnabled()) {
      const slot = dueSlot(nowMs, r);
      if (slot == null) continue;
      if (!(await scheduledReportRepository.claimSlot(r.id, slot, nowMs))) continue;
      try {
        await deliver(r, nowMs);
        await scheduledReportRepository.markSent(r.id);
        sent++;
        logger.info(`scheduled-report: sent ${r.id} (${r.kind}) to ${r.recipients.length} address(es)`);
      } catch (err) {
        const message = clientErrorMessage(err, 'The report could not be sent.');
        await scheduledReportRepository.markFailed(r.id, message).catch(() => undefined);
        logger.warn(`scheduled-report: ${r.id} failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return sent;
  },
};
