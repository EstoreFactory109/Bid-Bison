/**
 * What an "Ask me first" seller has waiting for their OK, read for the header pill and corner
 * panel (ai-activity summary), the page banner and the weekly summary, plus the email sent for
 * each new plan. Rules in utils/autopilot-approval.util.ts.
 *
 * Every read is best-effort: an unreadable table reads as "nothing waiting", never an error,
 * because these surfaces sit on every page.
 */
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { queueAutopilotNotice } from '../queues/email-sequence.queue.js';
import { marketplaceNameOf } from '../utils/marketplace.data.js';
import { logger } from '../utils/logger.js';
import {
  approvalEmailDue, planAwaitsApproval, planApprovalNotice,
  type ApprovalWaiting, type PlanWaiting, type WhileWaiting,
} from '../utils/autopilot-approval.util.js';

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

  /** The plan waiting for this marketplace, or null. */
  async waiting(dbName: string, marketplaceId: string): Promise<ApprovalWaiting | null> {
    try {
      const plan = await this.planWaiting(dbName, marketplaceId);
      return plan ? { plan } : null;
    } catch (err) {
      logger.warn(`autopilot-approval: read failed db=${dbName} mkt=${marketplaceId}: ${(err as Error).message}`);
      return null;
    }
  },

  /** What Autopilot does on its own while a plan waits (for the banner and the weekly summary). */
  async whileWaiting(dbName: string, marketplaceId: string): Promise<WhileWaiting> {
    const [settings, guard] = await Promise.all([
      autopilotRepository.getSettings(dbName, marketplaceId).catch(() => null),
      autopilotRepository.wasteGuardCampaigns(dbName, marketplaceId).catch(() => 0),
    ]);
    return { guarded: guard, blocks: settings?.negation_enabled === true, cap: settings?.monthly_budget_cap != null };
  },

  /**
   * The email when a plan is staged; one per plan (the job id keeps a retry from repeating it).
   * Sent while the seller's run of unapproved plans is under APPROVAL_EMAIL_STOP_DAYS old; after
   * that only the weekly summary reminds them. Returns whether it was queued.
   */
  async notifyReady(
    userId: string, dbName: string, marketplaceId: string, planId: number, campaigns: number | null, w: WhileWaiting,
    now = Math.floor(Date.now() / 1000),
  ): Promise<boolean> {
    const since = await autopilotRepository.waitingStreakSince(dbName, marketplaceId);
    if (!approvalEmailDue(since, now)) {
      logger.info(`autopilot-approval: plan=${planId} not emailed, waiting since ${since} userId=${userId} mkt=${marketplaceId}`);
      return false;
    }
    await queueAutopilotNotice(userId, planApprovalNotice(campaigns, marketplaceNameOf(marketplaceId), w),
      `autopilot-plan-ready-${userId}-${marketplaceId}-${planId}`);
    return true;
  },
};
