import type { RowDataPacket } from 'mysql2/promise';
import { userRepository } from '../repositories/user.repository.js';
import { userSettingRepository } from '../repositories/user-setting.repository.js';
import {
  getMarketplaceById,
  TIMEZONE_BY_MARKETPLACE,
} from '../utils/marketplace.data.js';
import {
  exchangeCodeForTokens,
  listAdvertisingProfiles,
  getAdvertisingRegion,
} from '../utils/amazon-oauth.js';
import { eventSeederService } from './event-seeder.service.js';
import { schedulerService } from './scheduler.service.js';
import { sendAccountConnectedNotification, type ConnectedAccountInfo } from './mail.service.js';
import { conversionTrackingService } from './conversion-tracking.service.js';
import { emailSequenceQueue } from '../queues/email-sequence.queue.js';
import { lifecycleEventService } from './lifecycle-event.service.js';
import { amsSubscriptionService } from './ams-subscription.service.js';
import { logger } from '../utils/logger.js';
import { invalidateAdminUsersList } from '../utils/cache.util.js';
import { requireTenantDbName } from '../repositories/tenant-lookup.repository.js';

/**
 * Re-copies the account's connected brand names to users.brand_names (Manage Users search)
 * right after a connection changes, instead of waiting for the next sweep. Best effort.
 */
async function refreshBrandNames(userId: string, dbName: string): Promise<void> {
  try {
    const { salesSnapshotService } = await import('./sales-snapshot.service.js');
    await salesSnapshotService.syncBrandNames(Number(userId), dbName);
    await invalidateAdminUsersList();
  } catch (err) {
    logger.warn(`user-setting: brand names refresh failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function credentialsFullyConnected(rows: { [key: string]: unknown }[]): boolean {
  const types = new Set(rows.map((r) => String(r['credential_type'])));
  return types.has('SP-API') && types.has('Advertising-API');
}

/**
 * Fires when both SP-API and Advertising-API are present after a credential save —
 * including re-connects (no hadBothBefore guard). Sends the team notification, stamps
 * `connected_at` (once, first connect only), and enqueues Email5 (immediate, every
 * connect) + Email6 (once, first connect only — see claimConnectedAt below).
 *
 * The user-facing "your first analysis is ready" (data-arrived) email is NOT
 * queued here — it is sent by the first-analysis-email poller once the account's
 * first fetch actually completes (see first-analysis-email.service.ts). Email5 is
 * a separate, faster "aha moment" built from live Ads API structure, not reports.
 */
/**
 * The brand and Amazon account type for the team email, from the saved credentials: the
 * Advertising-API row of that marketplace first (it carries both), else any credential's
 * brand. Best-effort: unreadable details give nulls. Exported for the tests.
 */
export function connectedAccountInfo(rows: RowDataPacket[], marketplaceId: string): ConnectedAccountInfo {
  const parsed = rows.filter((r) => Number(r['status'] ?? 1) === 1).map((r) => {
    let d: Record<string, unknown> = {};
    try {
      const raw = r['credential_details'];
      d = (typeof raw === 'string' ? JSON.parse(raw) : raw ?? {}) as Record<string, unknown>;
    } catch { /* unreadable details: no brand from this row */ }
    return { type: String(r['credential_type'] ?? ''), mkt: String(r['marketplace_id'] ?? ''), d };
  });
  const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const ads = parsed.find((p) => p.type === 'Advertising-API' && p.mkt === marketplaceId)
    ?? parsed.find((p) => p.type === 'Advertising-API');
  const brand = text(ads?.d['seller_name']) ?? parsed.map((p) => text(p.d['seller_name'])).find(Boolean) ?? null;
  return { brand, sellerType: text(ads?.d['seller_type']) };
}

async function notifyAccountConnected(
  userId: string,
  dbName: string,
  credentialType: string,
  marketplace: string,
  marketplaceId: string,
): Promise<void> {
  // A data-only account (eStore Factory's central fetch) is not a Bid Bison customer: no emails, no team alerts.
  const { esfAccountRepository } = await import('../repositories/esf-account.repository.js');
  if (await esfAccountRepository.isDataOnly(userId).catch(() => false)) return;
  // Only act when BOTH credential types are present
  const rows = await userSettingRepository.listCredentials(dbName);
  if (!credentialsFullyConnected(rows)) return;

  // Lifecycle flow 1's exit event. No-op unless a lifecycle flow is switched on.
  void lifecycleEventService.emit(userId, 'apis_connected');

  const user = await userRepository.findById(userId);
  if (!user?.email) return;

  // Notify team — fires every time both are connected, including re-connects
  sendAccountConnectedNotification(user.name ?? 'Unknown', user.email, credentialType, marketplace, connectedAccountInfo(rows, marketplaceId)).catch((err: unknown) => {
    console.error(`[user-setting] Account-connected notification failed for userId=${userId}:`, err);
  });

  // Atomically claim "first full connect" — only the winning caller schedules Email6.
  const firstConnect = await userRepository.claimConnectedAt(userId);

  // Email5 fires on every connect event (including reconnects), fixed jobId so a
  // burst of SP-API + Advertising-API completions for the same user naturally dedupes.
  emailSequenceQueue
    .add(
      'email5-connected-insight',
      { type: 'email5-connected-insight', userId, email: user.email, name: user.name ?? 'there', dbName, marketplaceId },
      { jobId: `email-email5-connected-insight-${userId}`, delay: 0 },
    )
    .catch((err: unknown) => {
      console.error(`[user-setting] Failed to queue email5-connected-insight for userId=${userId}:`, err);
    });

  // Email6 only on the actual first connect — not on every reconnect churn.
  if (firstConnect) {
    // Ad platforms: the account is live (Meta StartTrial). Server copy of the
    // browser's connect_amazon event; both use connect_<userId> as the event id.
    void conversionTrackingService.trackAmazonConnected(userId);

    emailSequenceQueue
      .add(
        'email6-inactive-login',
        { type: 'email6-inactive-login', userId, email: user.email, name: user.name ?? 'there', dbName },
        { jobId: `email-email6-inactive-login-${userId}`, delay: 4 * 24 * 60 * 60 * 1000 }, // ~96h (3-5d window midpoint)
      )
      .catch((err: unknown) => {
        console.error(`[user-setting] Failed to queue email6-inactive-login for userId=${userId}:`, err);
      });
  }

  // NOTE: the "data-arrived" / first-analysis email is intentionally NOT queued here.
  // It is now sent by the first-analysis-email poller when the first fetch actually
  // completes, instead of on a fixed 15-hour delay.
}

/**
 * Two sets of SP-API (Seller Central) app credentials. `old` = the original LWA client, which every SP-API
 * connection made before the switch was authorised with; `new` = the new LWA client (env LWA_NEW_*), used for
 * every new connection and reconnect once it is configured. A refresh token works only with the client that
 * created it, so each credential row keeps the client_id/client_secret it was made with. Advertising is unchanged.
 */
export type SpCredentialSet = 'old' | 'new' | 'sellerqi-old';
// `sellerqi-old` = SellerQI's original LWA client (env SELLERQI_OLD_LWA_CLIENT_ID/SECRET), a different client from
// Bid Bison's own `old` one: tokens eStore Factory pushes marked `old` were made with it and refresh only with it.

/** The set new SP-API connections (and reconnects) use: `new` once LWA_NEW_CLIENT_ID and _SECRET are set. */
export function spSetForNewConnections(): SpCredentialSet {
  return process.env['LWA_NEW_CLIENT_ID'] && process.env['LWA_NEW_CLIENT_SECRET'] ? 'new' : 'old';
}

/** True once SellerQI's original LWA client is configured (SELLERQI_OLD_LWA_CLIENT_ID and _SECRET). */
export function sellerQiOldConfigured(): boolean {
  return Boolean(process.env['SELLERQI_OLD_LWA_CLIENT_ID'] && process.env['SELLERQI_OLD_LWA_CLIENT_SECRET']);
}

export function resolveAppConfig(cfg: Record<string, string | undefined>, set: SpCredentialSet = 'old') {
  // aws_iam_access_key / aws_iam_secret_key are the column names used in the
  // master DB's app_configuration table (PHP-era naming).  Fall back to the
  // plain aws_access_key / aws_secret_key columns and then to env vars.
  const awsAccessKey =
    cfg['aws_iam_access_key'] || cfg['aws_access_key'] || process.env['AWS_ACCESS_KEY'] || '';
  const awsSecretKey =
    cfg['aws_iam_secret_key'] || cfg['aws_secret_key'] || process.env['AWS_SECRET_KEY'] || '';

  return {
    lwa_client_id:             cfg['lwa_client_id']             || process.env['LWA_CLIENT_ID']             || '',
    lwa_client_secret:         cfg['lwa_client_secret']         || process.env['LWA_CLIENT_SECRET']         || '',
    lwa_return_url:            cfg['lwa_return_url']            || process.env['LWA_RETURN_URL']            || '',
    lwa_application_id:        cfg['lwa_application_id']        || process.env['LWA_APPLICATION_ID']        || '',
    advertising_client_id:     cfg['advertising_client_id']     || process.env['ADVERTISING_CLIENT_ID']     || '',
    advertising_client_secret: cfg['advertising_client_secret'] || process.env['ADVERTISING_CLIENT_SECRET'] || '',
    advertising_return_url:    cfg['advertising_return_url']    || process.env['ADVERTISING_RETURN_URL']    || '',
    aws_access_key:            awsAccessKey,
    aws_secret_key:            awsSecretKey,
    lwa_arn:                   cfg['lwa_arn']                   || process.env['LWA_ARN']                   || '',
    ...(set === 'new' && spSetForNewConnections() === 'new' ? {
      lwa_client_id:      process.env['LWA_NEW_CLIENT_ID'] ?? '',
      lwa_client_secret:  process.env['LWA_NEW_CLIENT_SECRET'] ?? '',
      // Same Amazon app with a second client: the application id stays unless a new one is given.
      lwa_application_id: process.env['LWA_NEW_APPLICATION_ID'] || cfg['lwa_application_id'] || process.env['LWA_APPLICATION_ID'] || '',
    } : {}),
    ...(set === 'sellerqi-old' && sellerQiOldConfigured() ? {
      lwa_client_id:      process.env['SELLERQI_OLD_LWA_CLIENT_ID'] ?? '',
      lwa_client_secret:  process.env['SELLERQI_OLD_LWA_CLIENT_SECRET'] ?? '',
    } : {}),
  };
}

async function requireUserDb(userId: string): Promise<{ dbName: string }> {
  return { dbName: await requireTenantDbName(userId) };
}

/** Refusal when another advertising profile already holds the marketplace: names that profile so a reconnect picks it. */
function marketplaceTaken(owner: Record<string, unknown>, marketplaceName: string): Error {
  let details: Record<string, unknown> = {};
  try { details = JSON.parse(String(owner['credential_details'] ?? '{}')) ?? {}; } catch { /* unreadable */ }
  const name = details['seller_name'] ? `"${String(details['seller_name'])}" ` : '';
  const id = String(owner['profile_id'] ?? details['profile_id'] ?? '');
  return new Error(
    `This is a different advertising profile: ${marketplaceName} already has a connected advertising profile ` +
    `${name}${id ? `(profile ${id})` : ''}. Choose that profile to reconnect, or remove the marketplace in Settings first.`,
  );
}

async function saveSpCredential(
  dbName: string,
  userId: string,
  tokenResponse: { access_token: string; refresh_token: string },
  marketplaceId: string,
  sellerName: string | null,
  sellingPartnerId: string | null,
  appCfg: ReturnType<typeof resolveAppConfig>,
  isCogsConsider: number,
): Promise<void> {
  const existingMarketplace = await userSettingRepository.findCredentialByTypeAndMarketplace(
    dbName, 'SP-API', marketplaceId,
  );
  const mkt = getMarketplaceById(marketplaceId);

  // A live row here means a reconnect: allowed only for the SAME Amazon seller account
  // (Amazon's selling_partner_id). A different account would silently mix two sellers'
  // data under one marketplace, so it is refused and nothing is saved.
  let oldDetails: Record<string, unknown> = {};
  if (existingMarketplace) {
    try { oldDetails = JSON.parse(String(existingMarketplace['credential_details'] ?? '{}')) ?? {}; } catch { /* unreadable: no stored id */ }
    const oldId = String(existingMarketplace['profile_id'] ?? oldDetails['selling_partner_id'] ?? '') || null;
    if (!sellingPartnerId) {
      throw new Error('Amazon did not say which seller account was used. Please try again.');
    }
    if (oldId && oldId !== sellingPartnerId) {
      throw new Error(
        `This is a different Amazon seller account (${sellingPartnerId}) from the one connected to ` +
        `${mkt?.name ?? marketplaceId} (${oldId}). Sign in to Seller Central with the account connected before, ` +
        `or remove this marketplace in Settings and add it again.`,
      );
    }
    if (!oldId) logger.warn(`user-setting: SP reconnect of ${marketplaceId} for user ${userId} has no stored seller id; accepted ${sellingPartnerId}`);
  }

  const credentialDetails = JSON.stringify({
    access_token:       tokenResponse.access_token,
    refresh_token:      tokenResponse.refresh_token,
    seller_name:        (oldDetails['seller_name'] as string | undefined) || sellerName || sellingPartnerId || null,
    client_id:          appCfg.lwa_client_id,
    client_secret:      appCfg.lwa_client_secret,
    access_key:         appCfg.aws_access_key,
    secret_key:         appCfg.aws_secret_key,
    role_arn:           appCfg.lwa_arn,
    selling_partner_id: sellingPartnerId,
    region:             mkt?.region_name ?? null,
  });

  const row = {
    app_id:           null,
    app_type:         'Marketplace',
    credential_type:  'SP-API',
    credential_details: credentialDetails,
    marketplace_id:   marketplaceId,
    marketplace:      mkt?.name ?? null,
    region:           mkt?.region_name ?? null,
    status:           1,
    is_cogs_consider: isCogsConsider,
    profile_id:       sellingPartnerId ?? null,
  };
  // Same row, new tokens; updateCredentialById also clears the reconnect flag and reason.
  if (existingMarketplace) await userSettingRepository.updateCredentialById(dbName, existingMarketplace['id'] as number, row);
  else await userSettingRepository.insertCredential(dbName, row);

  const timezone = TIMEZONE_BY_MARKETPLACE[marketplaceId] ?? null;
  const existing = await userSettingRepository.findTimezone(dbName, userId, marketplaceId);
  if (!existing && timezone) {
    await userSettingRepository.insertTimezone(dbName, {
      userId,
      timezone,
      marketplaceId,
      marketplace: mkt?.name ?? null,
      region:      mkt?.region_name ?? null,
    });
  }
}

/**
 * Stores one Advertising-API profile in the tenant `user_credentials` (new row, or the profile's existing row updated)
 * and seeds its scheduler configs and timezone. Shared by the OAuth profile picker (saveAdProfile) and the eStore Factory
 * account push (internal-provisioning.service.ts), so both connect a profile the same way.
 *
 * Subscription tiers are priced on marketplace count, so this is the gate. It keys off whether the marketplace already
 * occupies a slot, NOT off which branch below runs. The update branch resurrects soft-deleted rows (updateCredentialById
 * clears deleted_at and sets status = 1), so reconnecting a previously-disconnected marketplace also increases the active
 * count and has to be checked. A genuine reconnect of a still-active marketplace is already counted, so it is never blocked.
 */
export async function writeAdsCredential(
  userId: string,
  dbName: string,
  input: { marketplaceId: string; profileId: string; credentialDetails: string },
): Promise<void> {
  const { marketplaceId, profileId, credentialDetails } = input;
  const mkt = getMarketplaceById(marketplaceId);

  const alreadyCounted = await userSettingRepository.hasActiveAdvertisingMarketplace(dbName, marketplaceId);
  if (!alreadyCounted) {
    const { subscriptionService } = await import('./subscription.service.js');
    await subscriptionService.assertCanConnectMarketplace(userId, dbName);
  }

  const existingByProfile = await userSettingRepository.findCredentialByProfileIdAny(dbName, profileId);
  if (existingByProfile) {
    // Re-activating/updating a profile row must not step on another active profile that already owns this marketplace.
    // Without this check the update path (which clears deleted_at) could create a second active credential for the same
    // marketplace before the DB index rejects it.
    const marketplaceOwner = await userSettingRepository.findCredentialByTypeAndMarketplace(dbName, 'Advertising-API', marketplaceId);
    if (marketplaceOwner && (marketplaceOwner['id'] as number) !== (existingByProfile['id'] as number)) {
      throw marketplaceTaken(marketplaceOwner, mkt?.name ?? marketplaceId);
    }
    await userSettingRepository.updateCredentialById(dbName, existingByProfile['id'] as number, {
      app_type:           'Marketplace',
      credential_type:    'Advertising-API',
      credential_details: credentialDetails,
      marketplace_id:     marketplaceId,
      marketplace:        mkt?.name ?? null,
      region:             mkt?.region_name ?? null,
      status:             1,
      profile_id:         profileId,
    });
  } else {
    const existingByMarketplace = await userSettingRepository.findCredentialByTypeAndMarketplace(dbName, 'Advertising-API', marketplaceId);
    if (existingByMarketplace) {
      throw marketplaceTaken(existingByMarketplace, mkt?.name ?? marketplaceId);
    }
    await userSettingRepository.insertCredential(dbName, {
      app_id:             null,
      app_type:           'Marketplace',
      credential_type:    'Advertising-API',
      credential_details: credentialDetails,
      marketplace_id:     marketplaceId,
      marketplace:        mkt?.name ?? null,
      region:             mkt?.region_name ?? null,
      status:             1,
      is_cogs_consider:   0,
      profile_id:         profileId,
    });
  }

  // Seed default ADV scheduler configs + events for this profile immediately. Idempotent: safe on re-connect.
  await eventSeederService.seedDefaultConfigs(
    userId, dbName, 'Advertising-API',
    marketplaceId, mkt?.name ?? null, mkt?.region_name ?? null, profileId,
  ).catch((err: unknown) => logger.warn(`user-setting: seedDefaultConfigs failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`));

  await ensureTimezone(dbName, userId, marketplaceId);
}

async function ensureTimezone(dbName: string, userId: string, marketplaceId: string): Promise<void> {
  const mkt = getMarketplaceById(marketplaceId);
  const timezone = TIMEZONE_BY_MARKETPLACE[marketplaceId] ?? null;
  const existing = await userSettingRepository.findTimezone(dbName, userId, marketplaceId);
  if (!existing && timezone) {
    await userSettingRepository.insertTimezone(dbName, {
      userId,
      timezone,
      marketplaceId,
      marketplace: mkt?.name ?? null,
      region:      mkt?.region_name ?? null,
    });
  }
}

/**
 * Stores (or, for the eStore Factory push, refreshes) the SP-API credential of one marketplace and seeds its scheduler.
 * A second OAuth connect of a marketplace is still refused by saveSpCredential; `replaceTokens` (eStore Factory, which
 * owns the connection) updates the stored tokens instead, so a repeated push is harmless.
 */
export async function writeSpCredential(
  userId: string,
  dbName: string,
  input: { accessToken: string; refreshToken: string; marketplaceId: string; sellerName: string | null; sellingPartnerId: string | null; isPrimary: boolean; credentials?: SpCredentialSet },
): Promise<void> {
  const rawCfg = await userSettingRepository.getAppConfig(dbName);
  // The set the refresh token was made with; the row must carry that set's client, or its refresh fails.
  const appCfg = resolveAppConfig(rawCfg as Record<string, string | undefined>, input.credentials ?? 'old');
  const existing = await userSettingRepository.findCredentialByTypeAndMarketplace(dbName, 'SP-API', input.marketplaceId);
  if (existing) {
    const details = JSON.parse(String(existing['credential_details'] ?? '{}')) as Record<string, unknown>;
    await userSettingRepository.updateCredentialById(dbName, existing['id'] as number, {
      credential_details: JSON.stringify({
        ...details,
        access_token:       input.accessToken || details['access_token'] || '',
        refresh_token:      input.refreshToken,
        client_id:          appCfg.lwa_client_id,
        client_secret:      appCfg.lwa_client_secret,
        selling_partner_id: input.sellingPartnerId ?? details['selling_partner_id'] ?? null,
        seller_name:        input.sellerName ?? details['seller_name'] ?? null,
      }),
      app_type:        'Marketplace',
      credential_type: 'SP-API',
      marketplace_id:  input.marketplaceId,
      marketplace:     (existing['marketplace'] as string | null) ?? getMarketplaceById(input.marketplaceId)?.name ?? null,
      region:          (existing['region'] as string | null) ?? getMarketplaceById(input.marketplaceId)?.region_name ?? null,
      status:          1,
      profile_id:      input.sellingPartnerId ?? (existing['profile_id'] as string | null) ?? null,
    });
  } else {
    await saveSpCredential(
      dbName, userId, { access_token: input.accessToken, refresh_token: input.refreshToken },
      input.marketplaceId, input.sellerName, input.sellingPartnerId, appCfg, input.isPrimary ? 1 : 0,
    );
  }
  const mkt = getMarketplaceById(input.marketplaceId);
  await eventSeederService.seedDefaultConfigs(
    userId, dbName, 'SP-API',
    input.marketplaceId, mkt?.name ?? null, mkt?.region_name ?? null,
  ).catch((err: unknown) => logger.warn(`user-setting: seedDefaultConfigs failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`));
}

/** The Amazon app ids and secrets (master app_configuration, else env). Same Amazon developer apps as eStore Factory. */
export async function amazonAppConfig(dbName?: string, set: SpCredentialSet = 'old'): Promise<ReturnType<typeof resolveAppConfig>> {
  const rawCfg = await userSettingRepository.getAppConfig(dbName);
  return resolveAppConfig(rawCfg as Record<string, string | undefined>, set);
}

export { notifyAccountConnected, refreshBrandNames };

export const userSettingService = {
  async getUserCredentials(userId: string, credentialType?: string, opts: { withSync?: boolean } = {}) {
    const user = await userRepository.findById(userId);
    const dbName = user?.db_name;

    // Always fetch from master DB — getAppConfig() no longer reads tenant DB.
    // The consent link is for a new connection or a reconnect, so it uses the set new connections use.
    const rawCfg = await userSettingRepository.getAppConfig();
    const appCfg = resolveAppConfig(rawCfg as Record<string, string | undefined>, spSetForNewConnections());

    const appConfig = {
      lwa_application_id:    appCfg.lwa_application_id,
      lwa_client_id:         appCfg.lwa_client_id,
      lwa_return_url:        appCfg.lwa_return_url,
      advertising_client_id: appCfg.advertising_client_id,
      advertising_return_url: appCfg.advertising_return_url,
    };

    const rawList = dbName
      ? await userSettingRepository.listCredentials(dbName, credentialType)
      : [];
    const list = rawList.map(row => {
      let profileId: string | null = null;
      if (row['credential_details']) {
        try {
          const details = JSON.parse(row['credential_details'] as string) as Record<string, unknown>;
          profileId = (details['profile_id'] as string) ?? null;
        } catch { /* ignore parse errors */ }
      }
      return { ...row, profile_id: profileId };
    });

    // Settings asks for when each connection's data last arrived; the header's account picker
    // calls this on every page and does not, so it pays nothing for it.
    if (opts.withSync && dbName) {
      await Promise.all(list.map(async (cred) => {
        const row = cred as Record<string, unknown>;
        const kind = row['credential_type'] === 'SP-API' ? 'SP-API' : 'Advertising-API';
        const mkt = String(row['marketplace_id'] ?? '');
        row['last_sync_at'] = mkt
          ? await userSettingRepository.lastSyncAt(dbName, mkt, kind)
          : null;
      }));
    }

    return { list, app_config: appConfig };
  },

  async generateRefreshToken(
    userId: string,
    input: {
      spapi_oauth_code:    string;
      selling_partner_id?: string;
      seller_name?:        string;
      marketplace_id:      string;
      other_marketplace_ids?: string[];
    },
  ): Promise<void> {
    const { dbName } = await requireUserDb(userId);

    // A new connection or a reconnect: the code is exchanged with, and the rows store, the new set's client.
    const rawCfg = await userSettingRepository.getAppConfig(dbName);
    const appCfg = resolveAppConfig(rawCfg as Record<string, string | undefined>, spSetForNewConnections());

    const tokenResp = await exchangeCodeForTokens(
      input.spapi_oauth_code,
      appCfg.lwa_return_url,
      appCfg.lwa_client_id,
      appCfg.lwa_client_secret,
    );

    await saveSpCredential(
      dbName, userId, tokenResp,
      input.marketplace_id, input.seller_name ?? null, input.selling_partner_id ?? null,
      appCfg, 1,
    );
    // Seed default scheduler configs + events for this marketplace immediately
    const _mktPrimary = getMarketplaceById(input.marketplace_id);
    await eventSeederService.seedDefaultConfigs(
      userId, dbName, 'SP-API',
      input.marketplace_id, _mktPrimary?.name ?? null, _mktPrimary?.region_name ?? null,
    ).catch((err: unknown) => logger.warn(`user-setting: seedDefaultConfigs failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`));

    for (const otherId of (input.other_marketplace_ids ?? [])) {
      await saveSpCredential(
        dbName, userId, tokenResp,
        otherId, input.seller_name ?? null, input.selling_partner_id ?? null,
        appCfg, 0,
      );
      const _mktOther = getMarketplaceById(otherId);
      await eventSeederService.seedDefaultConfigs(
        userId, dbName, 'SP-API',
        otherId, _mktOther?.name ?? null, _mktOther?.region_name ?? null,
      ).catch((err: unknown) => logger.warn(`user-setting: seedDefaultConfigs failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`));
    }

    const primaryMkt = getMarketplaceById(input.marketplace_id);
    await notifyAccountConnected(userId, dbName, 'Seller Central (SP-API)', primaryMkt?.name ?? input.marketplace_id, input.marketplace_id);
    for (const otherId of (input.other_marketplace_ids ?? [])) {
      const otherMkt = getMarketplaceById(otherId);
      await notifyAccountConnected(userId, dbName, 'Seller Central (SP-API)', otherMkt?.name ?? otherId, otherId);
    }
    await refreshBrandNames(userId, dbName);
  },

  async updateSpCredential(
    userId: string,
    input: { region: string; other_marketplace_ids: string[] },
  ): Promise<void> {
    const { dbName } = await requireUserDb(userId);

    const existing = await userSettingRepository.findCredentialByRegionAndType(dbName, input.region, 'SP-API');
    if (!existing) throw new Error('No SP-API credential found for the given region');

    const rawCfg = await userSettingRepository.getAppConfig(dbName);
    const details = JSON.parse(existing['credential_details'] as string) as Record<string, unknown>;
    // The other marketplaces share this row's refresh token, so they must keep the client it was made with.
    const baseCfg = resolveAppConfig(rawCfg as Record<string, string | undefined>);
    const appCfg = {
      ...baseCfg,
      lwa_client_id:     (details['client_id'] as string)     || baseCfg.lwa_client_id,
      lwa_client_secret: (details['client_secret'] as string) || baseCfg.lwa_client_secret,
    };

    const tokenResp = {
      access_token:  (details['access_token'] as string) ?? '',
      refresh_token: (details['refresh_token'] as string) ?? '',
    };
    const sellerName       = (details['seller_name'] as string)       ?? null;
    const sellingPartnerId = (details['selling_partner_id'] as string) ?? null;

    for (const marketplaceId of input.other_marketplace_ids) {
      const existingMarketplace = await userSettingRepository.findCredentialByTypeAndMarketplace(
        dbName, 'SP-API', marketplaceId,
      );
      if (existingMarketplace) {
        throw new Error('This marketplace already has a connected seller account');
      }

      await saveSpCredential(
        dbName, userId, tokenResp,
        marketplaceId, sellerName, sellingPartnerId,
        appCfg, 0,
      );
      const _mkt = getMarketplaceById(marketplaceId);
      await eventSeederService.seedDefaultConfigs(
        userId, dbName, 'SP-API',
        marketplaceId, _mkt?.name ?? null, _mkt?.region_name ?? null,
      ).catch((err: unknown) => logger.warn(`user-setting: seedDefaultConfigs failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`));
    }
  },

  async generateAdRefreshToken(
    userId: string,
    input: { ad_code: string; marketplace_id: string; seller_name?: string },
  ): Promise<unknown[]> {
    const user = await userRepository.findById(userId);
    if (!user?.db_name) throw new Error('User database not configured. Please re-login.');

    const rawCfg = await userSettingRepository.getAppConfig(user.db_name);
    const appCfg = resolveAppConfig(rawCfg as Record<string, string | undefined>);

    const tokenResp = await exchangeCodeForTokens(
      input.ad_code,
      appCfg.advertising_return_url,
      appCfg.advertising_client_id,
      appCfg.advertising_client_secret,
    );

    const region   = getAdvertisingRegion(input.marketplace_id);
    const profiles = await listAdvertisingProfiles(tokenResp.access_token, appCfg.advertising_client_id, region);

    await userRepository.updateAdvertisingFields(userId, {
      amazon_advertising_client_id:       appCfg.advertising_client_id,
      amazon_advertising_client_secret:   appCfg.advertising_client_secret,
      amazon_advertising_return_url:      appCfg.advertising_return_url,
      amazon_advertising_response:        JSON.stringify(profiles),
      amazon_advertising_access_token:    tokenResp.access_token,
      amazon_advertising_refresh_token:   tokenResp.refresh_token,
      amazon_advertising_token_type:      tokenResp.token_type,
      amazon_advertising_access_token_expiry: String(Math.floor(Date.now() / 1000) + (tokenResp.expires_in ?? 3600)),
    });

    return profiles;
  },

  async saveAdProfile(userId: string, adProfileIds: (string | number)[]): Promise<void> {
    const user = await userRepository.findById(userId);
    if (!user?.db_name) throw new Error('User database not configured. Please re-login.');
    if (!user.amazon_advertising_response) throw new Error('No advertising profiles found. Please connect advertising first.');

    const rawCfg = await userSettingRepository.getAppConfig(user.db_name);
    const appCfg = resolveAppConfig(rawCfg as Record<string, string | undefined>);

    const allProfiles = JSON.parse(user.amazon_advertising_response) as Array<Record<string, unknown>>;

    const marketplaceIdsInBatch = new Set<string>();
    for (const adProfileId of adProfileIds) {
      const profileId = String(adProfileId);
      const profileData = allProfiles.find((p) => String(p['profileId']) === profileId) ?? null;
      if (!profileData) {
        throw new Error(`Advertising profile ${profileId} was not found. Please reconnect your advertising account.`);
      }
      const accountInfo = (profileData['accountInfo'] as Record<string, unknown>) ?? {};
      const marketplaceId = (accountInfo['marketplaceStringId'] as string) ?? null;
      if (!marketplaceId) {
        throw new Error('Advertising profile is missing marketplace information');
      }
      if (marketplaceIdsInBatch.has(marketplaceId)) {
        throw new Error('Only one advertising profile is allowed per marketplace');
      }
      marketplaceIdsInBatch.add(marketplaceId);
    }

    const connectedProfiles: Array<{ marketplaceId: string; profileId: string }> = [];
    for (const adProfileId of adProfileIds) {
      const profileId = String(adProfileId);
      const profileData = allProfiles.find(
        p => String(p['profileId']) === profileId,
      ) ?? null;

      const accountInfo    = (profileData?.['accountInfo'] as Record<string, unknown>) ?? {};
      const marketplaceId  = (accountInfo['marketplaceStringId'] as string) ?? null;
      const adSellerName   = (accountInfo['name'] as string) ?? user.name;
      const adSellerType   = (accountInfo['type'] as string) ?? '';
      const region         = marketplaceId ? getAdvertisingRegion(marketplaceId) : 'na';

      const credentialDetails = JSON.stringify({
        seller_id:           (accountInfo['id'] as string) ?? null,
        marketplace_id:      marketplaceId,
        country_code:        (profileData?.['countryCode'] as string) ?? null,
        currency_code:       (profileData?.['currencyCode'] as string) ?? null,
        daily_budget:        (profileData?.['dailyBudget'] as number) ?? 0,
        time_zone:           (profileData?.['timezone'] as string) ?? null,
        return_url:          appCfg.advertising_return_url,
        access_token:        user.amazon_advertising_access_token,
        refresh_token:       user.amazon_advertising_refresh_token,
        seller_name:         adSellerName,
        seller_type:         adSellerType,
        client_id:           user.amazon_advertising_client_id,
        client_secret:       user.amazon_advertising_client_secret,
        token_type:          user.amazon_advertising_token_type,
        access_token_expiry: user.amazon_advertising_access_token_expiry,
        profile_id:          profileId,
        region,
      });

      if (marketplaceId) {
        await writeAdsCredential(userId, user.db_name, { marketplaceId, profileId, credentialDetails });
        connectedProfiles.push({ marketplaceId, profileId });
      }
    }

    // Trigger an immediate campaign sync (and register all recurring BullMQ jobs)
    // for every marketplace that was just connected. Without this, the user would
    // have to log out and back in before the first sync fires.
    schedulerService.registerForUser(userId, user.db_name).catch((err: unknown) => logger.warn(`user-setting: registerForUser failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`));

    // Hourly Marketing Stream feed (day-parting autopilot). Gated and non-throwing inside.
    for (const p of connectedProfiles) {
      void amsSubscriptionService.ensureForProfile(userId, user.db_name, p.marketplaceId, p.profileId);
    }

    // Notify team for each marketplace that was just connected
    for (const marketplaceId of marketplaceIdsInBatch) {
      const mkt = getMarketplaceById(marketplaceId);
      await notifyAccountConnected(userId, user.db_name, 'Advertising API', mkt?.name ?? marketplaceId, marketplaceId);
    }
    await refreshBrandNames(userId, user.db_name);
  },

  async deleteCredential(userId: string, credentialId: number): Promise<void> {
    const user = await userRepository.findById(userId);
    if (!user?.db_name) throw new Error('User database not configured. Please re-login.');
    const dbName = user.db_name;

    const credential = await userSettingRepository.findCredentialById(dbName, credentialId);
    if (!credential) throw new Error('Credential not found');

    // Archive Marketing Stream subscriptions first: the Ads client authenticates with the
    // credential row, which is unusable once soft-deleted.
    if (credential['credential_type'] === 'Advertising-API') {
      let amsProfileId = String(credential['profile_id'] ?? '');
      if (!amsProfileId) {
        try { amsProfileId = JSON.parse(credential['credential_details'] as string)?.profile_id ?? ''; }
        catch { /* ignore */ }
      }
      const amsMarketplaceId = String(credential['marketplace_id'] ?? '');
      if (amsProfileId && amsMarketplaceId) {
        await amsSubscriptionService.archiveForProfile(userId, dbName, amsMarketplaceId, amsProfileId)
          .catch((err: unknown) => logger.warn(`user-setting: AMS archive failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`));
      }
    }

    await userSettingRepository.deleteCredentialById(dbName, credentialId, Number(user.id ?? 0));

    if (credential['credential_type'] === 'Advertising-API') {
      let profileId: string = credential['profile_id'] as string ?? '';
      if (!profileId) {
        try { profileId = JSON.parse(credential['credential_details'] as string)?.profile_id ?? ''; }
        catch { /* ignore */ }
      }
      if (profileId) {
        await userSettingRepository.deactivateSchedulerByProfileId(dbName, profileId);
      }
    } else if (credential['credential_type'] === 'SP-API') {
      const marketplaceId = credential['marketplace_id'] as string;
      if (marketplaceId) {
        await userSettingRepository.deactivateSchedulerByMarketplace(dbName, marketplaceId);
      }
    }
    await refreshBrandNames(userId, dbName);
  },
};
