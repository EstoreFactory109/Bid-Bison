import { and, eq } from 'drizzle-orm';
import { db } from '../config/db.js';
import { agencyBroadcastStatus } from '../db/schema.js';

export type BroadcastType = 'rule' | 'ai_strategy' | 'day_parting';
export type BroadcastOutcomeStatus = 'applied' | 'no_campaigns' | 'failed';

export const agencyBroadcastStatusRepository = {
  /** Records the latest outcome for one (agency, broadcast, client) tuple — replaces any prior row. */
  async recordOutcome(input: {
    agencyId: number;
    broadcastType: BroadcastType;
    broadcastKey: string;
    clientId: number;
    status: BroadcastOutcomeStatus;
    errorMessage?: string | null;
    campaigns?: number | null;
  }): Promise<void> {
    const match = and(
      eq(agencyBroadcastStatus.agency_id, input.agencyId),
      eq(agencyBroadcastStatus.broadcast_type, input.broadcastType),
      eq(agencyBroadcastStatus.broadcast_key, input.broadcastKey),
      eq(agencyBroadcastStatus.client_id, input.clientId),
    );
    await db.delete(agencyBroadcastStatus).where(match).catch(() => null);
    await db.insert(agencyBroadcastStatus).values({
      agency_id:      input.agencyId,
      broadcast_type: input.broadcastType,
      broadcast_key:  input.broadcastKey,
      client_id:      input.clientId,
      status:         input.status,
      error_message:  input.errorMessage ?? null,
      campaigns:      input.campaigns ?? null,
      updated_at:     Date.now(),
    }).catch(() => null);
  },

  /** Fetches the last recorded outcome for one client, if any. */
  async getOutcome(input: {
    agencyId: number;
    broadcastType: BroadcastType;
    broadcastKey: string;
    clientId: number;
  }): Promise<{ status: BroadcastOutcomeStatus; error_message: string | null; campaigns: number | null; updated_at: number } | null> {
    const rows = await db.select().from(agencyBroadcastStatus).where(and(
      eq(agencyBroadcastStatus.agency_id, input.agencyId),
      eq(agencyBroadcastStatus.broadcast_type, input.broadcastType),
      eq(agencyBroadcastStatus.broadcast_key, input.broadcastKey),
      eq(agencyBroadcastStatus.client_id, input.clientId),
    )).limit(1).catch(() => []);
    const row = rows[0];
    if (!row) return null;
    return {
      status: row.status as BroadcastOutcomeStatus,
      error_message: row.error_message,
      campaigns: row.campaigns,
      updated_at: row.updated_at,
    };
  },
};
