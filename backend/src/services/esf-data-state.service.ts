import { z } from 'zod';
import { and, eq } from 'drizzle-orm';
import { db } from '../config/db.js';
import { esfDataState } from '../db/schema.js';
import { esfAccountRepository } from '../repositories/esf-account.repository.js';
import { InternalRequestError } from './internal-provisioning.service.js';
import { esfSharedDocumentsService } from './esf-shared-documents.service.js';
import { logger } from '../utils/logger.js';

/**
 * Central fetch, "one last updated date": eStore Factory (SellerQI) sends the last marketplace day for which every kind of the seller's
 * data (sales and fees, Ads, refunds) is complete, and the date window per data type (POST /internal/v1/data/state, scope data:write).
 * All three apps show data up to that day, so none is a day ahead of another.
 */
const stateSchema = z.object({
  sfUserId: z.string().uuid(),
  country: z.string().min(2).max(8),
  region: z.string().min(2).max(8).optional(),
  marketplaceId: z.string().min(1).max(20),
  through: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  windows: z.record(z.string(), z.number().int().positive().max(730)).optional(),
});

async function receive(body: unknown, nowMs = Date.now()): Promise<{ stored: boolean; reason?: string }> {
  const parsed = stateSchema.safeParse(esfSharedDocumentsService.messageOf(body));
  if (!parsed.success) throw new InternalRequestError(400, `Invalid data state: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  const m = parsed.data;
  const user = await esfAccountRepository.findBySfUserId(m.sfUserId);
  if (!user) return { stored: false, reason: 'no Bid Bison account for this eStore Factory user' };
  const windows = m.windows ? JSON.stringify(m.windows) : null;
  const now = Math.floor(nowMs / 1000);
  await db.insert(esfDataState).values({ user_id: user.id, marketplace_id: m.marketplaceId, country: m.country, through: m.through, windows, updated_at: now })
    .onDuplicateKeyUpdate({ set: { through: m.through, country: m.country, windows, updated_at: now } });
  logger.info(`esf data state: user ${user.id} ${m.marketplaceId} data up to ${m.through}`);
  return { stored: true };
}

/** The shared "data up to" day for a user's marketplace, or null (not sent yet: the app's own data decides, as before). */
async function getDataThrough(userId: number, marketplaceId: string): Promise<string | null> {
  try {
    const rows = await db.select({ through: esfDataState.through }).from(esfDataState)
      .where(and(eq(esfDataState.user_id, userId), eq(esfDataState.marketplace_id, marketplaceId))).limit(1);
    return rows[0]?.through ?? null;
  } catch {
    return null; // never block a page on this
  }
}

/** Caps a date range's end at the shared day (YYYY-MM-DD strings); unchanged when there is none or the range ends earlier. */
export function capToThrough(end: string, through: string | null): string {
  return through && end > through ? through : end;
}

export const esfDataStateService = { receive, getDataThrough, stateSchema };
