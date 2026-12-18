import { z } from 'zod';
import { db } from '../config/db.js';
import { esfSharedDocuments } from '../db/schema.js';
import { esfAccountRepository } from '../repositories/esf-account.repository.js';
import { InternalRequestError } from './internal-provisioning.service.js';
import { logger } from '../utils/logger.js';

/**
 * A report eStore Factory (SellerQI) already fetched from Amazon and shares with Bid Bison (POST /internal/v1/data/documents, scope
 * data:write), so the seller's one Amazon allowance is not spent twice. The message is kept in `esf_shared_documents`; ts_pipeline
 * (`crons/sharedDocuments.ts`) downloads it and, by BIDBISON_SHARED_ORDERS, compares it with or saves it into `order_report_data`.
 */
const documentSchema = z.object({
  sfUserId: z.string().uuid(),
  type: z.string().min(1).max(32),
  marketplaceId: z.string().min(1).max(20),
  from: z.string().refine((s) => !Number.isNaN(Date.parse(s))),
  to: z.string().refine((s) => !Number.isNaN(Date.parse(s))),
  rows: z.number().int().nonnegative(),
  documentId: z.string().regex(/^[0-9a-f]{24}$/i),
  path: z.string().regex(/^\/internal\/v1\/data\/documents\/[0-9a-f]{24}$/i),
  token: z.string().min(20).max(4000),
  expiresAt: z.string().refine((s) => !Number.isNaN(Date.parse(s))),
  gzip: z.boolean().default(true),
});

/** The outbox sends { id, type, seq, createdAt, data }; a bare body (tests, scripts) is taken as it is. */
function messageOf(body: unknown): unknown {
  if (body && typeof body === 'object' && !Array.isArray(body)) {
    const b = body as Record<string, unknown>;
    if (typeof b.type === 'string' && b.data && typeof b.data === 'object' && !Array.isArray(b.data)) return b.data;
  }
  return body;
}

const USED_TYPES = new Set(['orders', 'listings']);

export interface ReceiveResult { stored: boolean; reason?: string }

async function receive(body: unknown, nowMs = Date.now()): Promise<ReceiveResult> {
  const parsed = documentSchema.safeParse(messageOf(body));
  if (!parsed.success) throw new InternalRequestError(400, `Invalid shared document: ${parsed.error.issues.map((i) => i.path.join('.')).join(', ')}`);
  const m = parsed.data;
  if (!USED_TYPES.has(m.type)) return { stored: false, reason: `type ${m.type} is not used` };
  const expires = Math.floor(Date.parse(m.expiresAt) / 1000);
  if (expires * 1000 <= nowMs) return { stored: false, reason: 'expired' };
  const user = await esfAccountRepository.findBySfUserId(m.sfUserId);
  if (!user) return { stored: false, reason: 'no Bid Bison account for this eStore Factory user' };
  if (!user.db_name) return { stored: false, reason: 'account has no database yet' };
  const now = Math.floor(nowMs / 1000);
  await db.insert(esfSharedDocuments).values({
    user_id: user.id, document_id: m.documentId, type: m.type, marketplace_id: m.marketplaceId, range_from: m.from, range_to: m.to,
    rows_count: m.rows, path: m.path, token: m.token, gzip: m.gzip, expires_at: expires, status: 'pending', created_at: now,
  }).onDuplicateKeyUpdate({ set: { token: m.token, expires_at: expires } });
  logger.info(`esf shared document ${m.documentId} (${m.type} ${m.marketplaceId} ${m.from} to ${m.to}, ${m.rows} rows) waiting for user ${user.id}`);
  return { stored: true };
}

export const esfSharedDocumentsService = { receive, messageOf };
