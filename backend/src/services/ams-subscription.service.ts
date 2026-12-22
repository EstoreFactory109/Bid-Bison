/**
 * Creates, archives and reconciles Amazon Marketing Stream subscriptions — one per
 * (ad profile × dataset), each pointing at the SQS queue configured for the profile's Ads region.
 *
 * A new subscription starts PENDING: Amazon's SNS topic first posts a SubscriptionConfirmation
 * into our queue, which the poller confirms (ams-poller.service.ts). Data flows only after that.
 */
import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { getTenantPool } from '../lib/tenant-db.js';
import {
  AMS_DATASETS, AMS_SUBSCRIPTION_CONTENT_TYPE, getAmsDestinations, isAmsAllowedForUser,
  type AdsRegion,
} from '../config/ams.config.js';
import { amsSubscriptionRepository, type AmsSubscriptionRow } from '../repositories/ams-subscription.repository.js';
import { amsSchemaBackfillService } from './user-db-migration.service.js';
import { userRepository } from '../repositories/user.repository.js';
import { dataFetchGate } from './data-fetch-gate.service.js';
import { logger } from '../utils/logger.js';

const LIVE_STATUSES = new Set(['PENDING', 'ACTIVE']);

/** Amazon's subscription status → ours. */
export function mapAmazonStatus(raw: unknown): string {
  const s = String(raw ?? '').toUpperCase();
  if (s === 'ACTIVE') return 'ACTIVE';
  if (s === 'ARCHIVED') return 'ARCHIVED';
  if (s === 'PROVISIONING' || s === 'PENDING_CONFIRMATION') return 'PENDING';
  if (s.startsWith('FAILED')) return 'FAILED';
  return 'PENDING';
}

function errMsg(err: unknown): string {
  return (err instanceof Error ? err.message : String(err)).slice(0, 1000);
}

export const amsSubscriptionService = {
  /**
   * Subscribes one ad profile to every v1 dataset. Idempotent: datasets already PENDING/ACTIVE
   * are left alone, so this is safe on every reconnect. Never throws — a connection flow must
   * not fail because of Marketing Stream.
   */
  async ensureForProfile(userId: string | number, dbName: string, marketplaceId: string, profileId: string): Promise<void> {
    if (!isAmsAllowedForUser(userId)) return;
    // Data of every account that is not deleted (viewing is free).
    if (!(await dataFetchGate.isReportFetchAllowed(userId))) return;
    const uid = Number(userId);

    try {
      const client = new AmazonAdvertisingClient(dbName, marketplaceId, profileId);
      const cred = await client.getCredential();
      const region = (cred.region ?? 'na') as AdsRegion;
      const regionDestinations = getAmsDestinations()[region];
      if (!regionDestinations) {
        logger.warn(`ams: no destinations configured for Ads region "${region}", userId=${uid} profile=${profileId} not subscribed`);
        return;
      }

      // Tables must exist before Amazon can deliver into them.
      await amsSchemaBackfillService.ensureForTenant(dbName);

      const existing = new Map(
        (await amsSubscriptionRepository.findForProfile(uid, profileId)).map((r) => [r.dataset_id, r]),
      );

      for (const dataset of AMS_DATASETS) {
        const dest = regionDestinations[dataset];
        if (!dest) continue;
        const prior = existing.get(dataset);
        if (prior && LIVE_STATUSES.has(prior.status) && prior.subscription_id && prior.destination_arn === dest.queueArn) continue;

        const base = {
          user_id: uid, db_name: dbName, marketplace_id: marketplaceId, profile_id: profileId,
          region, dataset_id: dataset, destination_arn: dest.queueArn,
        };
        try {
          const resp = await client.post<{ subscriptionId?: string }>(
            '/streams/subscriptions',
            {
              clientRequestToken: randomUUID(),
              dataSetId: dataset,
              destinationArn: dest.queueArn,
              notes: `bidbison user ${uid} profile ${profileId}`.slice(0, 128),
            },
            AMS_SUBSCRIPTION_CONTENT_TYPE,
          );
          await amsSubscriptionRepository.upsert({
            ...base, subscription_id: resp.subscriptionId ?? null, status: 'PENDING', last_error: null,
          });
          logger.info(`ams: subscribed userId=${uid} profile=${profileId} dataset=${dataset} id=${resp.subscriptionId ?? '?'}`);
        } catch (err) {
          await amsSubscriptionRepository.upsert({
            ...base, subscription_id: null, status: 'FAILED', last_error: errMsg(err),
          });
          logger.warn(`ams: subscribe failed userId=${uid} profile=${profileId} dataset=${dataset}: ${errMsg(err)}`);
        }
      }
    } catch (err) {
      logger.warn(`ams: ensureForProfile failed userId=${uid} profile=${profileId}: ${errMsg(err)}`);
    }
  },

  /**
   * Archives a profile's subscriptions. Must run BEFORE the credential is soft-deleted —
   * the Ads client can only authenticate with an active credential row.
   */
  async archiveForProfile(userId: string | number, dbName: string, marketplaceId: string, profileId: string): Promise<void> {
    const uid = Number(userId);
    const rows = await amsSubscriptionRepository.findForProfile(uid, profileId).catch(() => [] as AmsSubscriptionRow[]);
    const live = rows.filter((r) => r.status !== 'ARCHIVED');
    if (!live.length) return;

    const client = new AmazonAdvertisingClient(dbName, marketplaceId, profileId);
    for (const row of live) {
      try {
        if (row.subscription_id) {
          await client.put(
            `/streams/subscriptions/${encodeURIComponent(row.subscription_id)}`,
            { status: 'ARCHIVED', notes: 'credential disconnected' },
            AMS_SUBSCRIPTION_CONTENT_TYPE,
          );
        }
        await amsSubscriptionRepository.setStatus(row.id, 'ARCHIVED');
      } catch (err) {
        // Marked archived locally either way: the credential is going away, and the ingest
        // worker drops messages for archived rows, so nothing is written for this profile.
        await amsSubscriptionRepository.setStatus(row.id, 'ARCHIVED', `remote archive failed: ${errMsg(err)}`);
        logger.warn(`ams: archive failed subscription=${row.subscription_id}: ${errMsg(err)}`);
      }
    }
  },

  /** Subscribes every active Advertising-API profile of one user. Used by the admin backfill. */
  async subscribeUser(userId: string | number): Promise<{ profiles: number }> {
    const user = await userRepository.findById(String(userId));
    if (!user?.db_name) return { profiles: 0 };
    const [rows] = await getTenantPool(user.db_name).query<RowDataPacket[]>(
      `SELECT marketplace_id,
              COALESCE(profile_id, JSON_UNQUOTE(JSON_EXTRACT(credential_details, '$.profile_id'))) AS profile_id
       FROM user_credentials
       WHERE status = 1 AND credential_type = 'Advertising-API' AND deleted_at IS NULL`,
    );
    let profiles = 0;
    for (const r of rows) {
      if (!r['marketplace_id'] || !r['profile_id']) continue;
      await this.ensureForProfile(userId, user.db_name, String(r['marketplace_id']), String(r['profile_id']));
      profiles += 1;
    }
    return { profiles };
  },

  /** Pulls Amazon's view of every non-archived subscription and fixes local status drift. */
  async reconcile(userId?: number): Promise<{ checked: number; changed: number }> {
    const rows = (await amsSubscriptionRepository.list(userId ? { userId } : {}))
      .filter((r) => r.subscription_id && r.status !== 'ARCHIVED');
    let changed = 0;
    for (const row of rows) {
      try {
        const client = new AmazonAdvertisingClient(row.db_name, row.marketplace_id, row.profile_id);
        const resp = await client.get<Record<string, unknown>>(
          `/streams/subscriptions/${encodeURIComponent(row.subscription_id!)}`,
          undefined,
          AMS_SUBSCRIPTION_CONTENT_TYPE,
        );
        const sub = (resp['subscription'] as Record<string, unknown> | undefined) ?? resp;
        const status = mapAmazonStatus(sub['status']);
        if (status !== row.status) {
          await amsSubscriptionRepository.setStatus(row.id, status, (sub['statusReason'] as string | undefined) ?? null);
          changed += 1;
        }
      } catch (err) {
        logger.warn(`ams: reconcile failed subscription=${row.subscription_id}: ${errMsg(err)}`);
      }
    }
    return { checked: rows.length, changed };
  },
};
