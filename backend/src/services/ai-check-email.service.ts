/**
 * ai-check-email.service.ts — the one email tied to a single AI check: the first finished check
 * of a seller who is on a free trial.
 *
 * ONE EMAIL, NOT ONE PER CHECK. The AI checks every 48 hours; mailing each one would be spam and
 * trains people to unsubscribe. The seller sees every check on screen (header pill, Check Report,
 * timeline); the inbox gets this first one, the trial-ending notice (which carries the AI's
 * results), and the weekly digest.
 *
 * Best-effort: the rule engine calls this after a check and a failure here must never touch it.
 */

import { getTenantPool } from '../lib/tenant-db.js';
import { emailSequenceQueue } from '../queues/email-sequence.queue.js';
import { userRepository } from '../repositories/user.repository.js';
import { logger } from '../utils/logger.js';
import type { AiCheck } from './ai-check.service.js';

export async function maybeQueueFirstCheckEmail(userId: string, dbName: string, check: AiCheck): Promise<void> {
  try {
    if (!check.id) return; // a preview wrote no check
    const c = check.counts();
    if (c.seen === 0) return; // nothing was looked at: nothing true to report

    // Only the very first finished check on the account.
    const [rows] = await getTenantPool(dbName).query<Array<{ n: number }> & import('mysql2/promise').RowDataPacket[]>(
      `SELECT COUNT(*) AS n FROM ai_check_runs WHERE status = 'done'`,
    );
    if (Number(rows[0]?.['n']) !== 1) return;

    const user = await userRepository.findById(Number(userId));
    if (!user || user.stripe_status !== 'trialing' || user.email_subscribed === 0) return;

    await emailSequenceQueue.add(
      'ai-first-check',
      {
        type: 'ai-first-check', userId, email: user.email ?? '', name: user.name ?? '', dbName,
        aiCheck: { seen: c.seen, left_alone: c.left_alone, adjusted: c.raised + c.lowered, measuring: c.measuring },
      },
      // One per user, ever: a retry or a second sweep cannot send it twice.
      { jobId: `email-ai-first-check-${userId}` },
    );
  } catch (err) {
    logger.warn(`ai-check-email: could not queue the first-check email for ${userId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}
