/**
 * What an "Ask me first" seller has waiting for their OK, read for the header pill and corner
 * panel (ai-activity summary) and the weekly summary, plus the one reminder email for a plan
 * left unapproved. Rules in utils/autopilot-approval.util.ts.
 *
 * Every read is best-effort: an unreadable table reads as "nothing waiting", never an error,
 * because these surfaces sit on every page.
 */
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { isPacerLive, paceMonth } from './budget-pacer.service.js';
import { queueAutopilotNotice } from '../queues/email-sequence.queue.js';
import { marketplaceNameOf } from '../utils/marketplace.data.js';
import { logger } from '../utils/logger.js';
import {
  APPROVAL_REMINDER_KIND, approvalOf, budgetWaitingOf, planAwaitsApproval, planApprovalNotice, reminderDue,
  type ApprovalWaiting, type PlanWaiting,
} from '../utils/autopilot-approval.util.js';

const BUDGET_KINDS = ['budget_paced', 'budget_cap_reached', 'budget_restored', 'budget_waiting'];

export const autopilotApprovalService = {
  /** The staged plan the seller has to approve, or null. */
  async planWaiting(dbName: string, marketplaceId: string): Promise<PlanWaiting | null> {
    const [settings, latest] = await Promise.all([
      autopilotRepository.getSettings(dbName, marketplaceId),
      autopilotRepository.latestPlan(dbName, marketplaceId),
    ]);
    if (!latest || !planAwaitsApproval(settings, latest)) return null;
    // The campaign count is only derived by listPlans; the newest staged row is the same plan.
    const { rows } = await autopilotRepository.listPlans(dbName, { marketplace_id: marketplaceId, status: 'staged' }, 1, 0);
    const counted = rows[0]?.id === latest.id ? rows[0]?.assignment_count ?? null : null;
    return { id: latest.id, campaigns: counted, since: latest.staged_at ?? latest.created_at ?? Math.floor(Date.now() / 1000) };
  },

  /** Everything waiting for this marketplace (plan, monthly budget step), or null. */
  async waiting(dbName: string, marketplaceId: string, today = new Date()): Promise<ApprovalWaiting | null> {
    try {
      const [plan, settings, last] = await Promise.all([
        this.planWaiting(dbName, marketplaceId),
        autopilotRepository.getSettings(dbName, marketplaceId),
        autopilotRepository.lastEventOfKind(dbName, marketplaceId, BUDGET_KINDS),
      ]);
      const asks = isPacerLive() && settings?.mode === 'suggest' && settings.paused_at == null;
      const budget = budgetWaitingOf(asks, (last?.detail ?? null) as Parameters<typeof budgetWaitingOf>[1], paceMonth(0, 0, today).month);
      return approvalOf(plan, budget);
    } catch (err) {
      logger.warn(`autopilot-approval: read failed db=${dbName} mkt=${marketplaceId}: ${(err as Error).message}`);
      return null;
    }
  },

  /** The email when a plan is staged ("ready"); one per plan, the job id keeps a retry from repeating it. */
  async notifyReady(userId: string, marketplaceId: string, planId: number, campaigns: number | null): Promise<void> {
    const now = Math.floor(Date.now() / 1000);
    await queueAutopilotNotice(userId, planApprovalNotice('ready', campaigns, marketplaceNameOf(marketplaceId), now, now),
      `autopilot-plan-ready-${userId}-${marketplaceId}-${planId}`);
  },

  /**
   * Daily (the budget-pace tick): one reminder email for a plan still waiting REMIND_AFTER_DAYS
   * after it was staged. A diary line is the latch (the email queue forgets old job ids).
   */
  async remindIfWaiting(userId: string, dbName: string, marketplaceId: string, now = Math.floor(Date.now() / 1000)): Promise<boolean> {
    const plan = await this.planWaiting(dbName, marketplaceId);
    if (!plan) return false;
    const last = await autopilotRepository.lastEventOfKind(dbName, marketplaceId, [APPROVAL_REMINDER_KIND]);
    const reminded = Number((last?.detail as { plan_id?: unknown } | null)?.plan_id) === plan.id;
    if (!reminderDue(plan, now, reminded)) return false;
    // Latch first: a failed diary write must not turn into a daily email.
    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId, kind: APPROVAL_REMINDER_KIND, plan_id: plan.id, detail: { plan_id: plan.id },
      message: 'We emailed you a reminder: a plan is waiting for your approval.',
    });
    await queueAutopilotNotice(userId, planApprovalNotice('reminder', plan.campaigns, marketplaceNameOf(marketplaceId), now, plan.since),
      `autopilot-plan-reminder-${userId}-${marketplaceId}-${plan.id}`);
    return true;
  },
};
