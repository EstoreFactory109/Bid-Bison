import { z } from 'zod';
import { esfAccountRepository, type EsfUserRow } from '../repositories/esf-account.repository.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { ensureDbPlans, getEnvPlanByKey } from '../lib/stripe-plans.js';
import { lwaRefresh } from '../utils/lwa-refresh.util.js';
import { getAdvertisingRegion, listAdvertisingProfiles } from '../utils/amazon-oauth.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { assertSafeDbName } from '../lib/tenant-db.js';
import { logger } from '../utils/logger.js';
import { dbProvisionerService } from './db-provisioner.service.js';
import { eventSeederService } from './event-seeder.service.js';
import { schedulerService } from './scheduler.service.js';
import { amsSubscriptionService } from './ams-subscription.service.js';
import {
  amazonAppConfig, notifyAccountConnected, refreshBrandNames, writeAdsCredential, writeSpCredential,
} from './user-setting.service.js';
import type { BillingInterval, PlanName, SubscriptionStatus } from '../types/advertising.types.js';

/**
 * The eStore Factory side of an account (internal.routes.ts). eStore Factory owns sign-up, the Amazon connection, the
 * card and the subscription; it pushes them here and Bid Bison does what its own onboarding would have done:
 * create the user and tenant DB, store the SP-API and Ads credentials, and start the first fetch. The daily fetch then
 * continues on its own (event seeder + ts_pipeline), exactly as for any other account.
 *
 * Every step is idempotent: eStore Factory retries a message until it gets a 2xx, so the same push can arrive twice.
 */

/**
 * The brand name and Seller / Vendor of one Ads profile, from Amazon's profile list. eStore Factory may push an Ads
 * profile without them; the account then read as the person's own name with no type in Manage Users and the team
 * email until a later push filled them in (Ankan Mandal, user 678, Dec 2026).
 */
export function profileAccountInfo(profiles: unknown[], profileId: string): { name: string | null; type: string | null } {
  const p = profiles.find((x) => String((x as Record<string, unknown>)?.['profileId'] ?? '') === String(profileId)) as Record<string, unknown> | undefined;
  const info = (p?.['accountInfo'] ?? {}) as Record<string, unknown>;
  const name = typeof info['name'] === 'string' && info['name'].trim() ? info['name'].trim() : null;
  const type = typeof info['type'] === 'string' && info['type'].trim() ? info['type'].trim().toLowerCase() : null;
  return { name, type };
}

export class InternalRequestError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

const billingSchema = z.object({
  seq: z.number().int().positive(),
  paymentStatus: z.string().max(24),
  renewalDate: z.number().int().nullable(),
  planKey: z.string().max(24).nullable(),
  priceId: z.string().max(64).nullable().optional(),
  interval: z.string().max(8),
  stripeSubscriptionId: z.string().max(64),
  stripeCustomerId: z.string().max(64),
  stripeStatus: z.string().max(24),
  amountCents: z.number().int(),
  currency: z.string().max(3),
  currentPeriodStart: z.number().int().nullable(),
  currentPeriodEnd: z.number().int().nullable(),
  trialStart: z.number().int().nullable(),
  trialEnd: z.number().int().nullable(),
  cancelAtPeriodEnd: z.boolean(),
  canceledAt: z.number().int().nullable(),
});

const token = z.string().min(10).max(2048);

const accountSchema = z.object({
  data: z.object({
    user: z.object({
      sfUserId: z.string().min(1).max(36),
      email: z.string().email().max(255),
      firstName: z.string().max(255).default(''),
      lastName: z.string().max(255).default(''),
      phone: z.string().max(50).nullable().optional(),
    }),
    billing: billingSchema,
    amazon: z.object({
      spApi: z.array(z.object({
        country: z.string().max(8),
        marketplaceId: z.string().max(32),
        isPrimary: z.boolean().default(false),
        sellingPartnerId: z.string().max(128).nullable(),
        refreshToken: token,
      })).max(30),
      ads: z.array(z.object({
        country: z.string().max(8),
        marketplaceId: z.string().max(32),
        profileId: z.string().min(1).max(64),
        countryCode: z.string().max(8).nullable(),
        currencyCode: z.string().max(16).nullable(),
        timezone: z.string().max(64).nullable(),
        accountInfoId: z.string().max(64).nullable(),
        accountName: z.string().max(255).nullable(),
        accountType: z.string().max(16).nullable(),
        refreshToken: token,
      })).max(30),
    }),
  }),
});

const billingStateSchema = z.object({ data: z.object({ sfUserId: z.string().min(1).max(36), billing: billingSchema }) });

type BillingState = z.infer<typeof billingSchema>;

function parse<T>(schema: z.ZodType<T>, body: unknown): T {
  const result = schema.safeParse(body);
  if (!result.success) {
    const where = result.error.issues[0]?.path.join('.') ?? 'body';
    throw new InternalRequestError(400, `Invalid request at ${where}`);
  }
  return result.data;
}

const LIVE = new Set(['trialing', 'active', 'canceling']);

/** users.stripe_* plus the tenant user_subscriptions row, the same pair Bid Bison's own Stripe sync writes. */
async function applyBilling(user: EsfUserRow, billing: BillingState): Promise<boolean> {
  const applied = await esfAccountRepository.applyBilling(user.id, billing.seq, {
    stripeStatus: billing.paymentStatus,
    renewalDate: billing.renewalDate,
    cardOnFile: LIVE.has(billing.paymentStatus),
  });
  if (!applied) {
    logger.info(`esf: billing seq=${billing.seq} for userId=${user.id} is older than the one applied, ignored`);
    return false;
  }

  if (user.db_name) {
    assertSafeDbName(user.db_name);
    await ensureDbPlans().catch((err: unknown) => logger.warn(`esf: ensureDbPlans failed: ${String(err)}`));
    const interval: BillingInterval = billing.interval === 'year' ? 'year' : 'month';
    // Same Stripe account, same prices: the price id finds the catalogue row; the plan key is the fallback.
    const envPrice = billing.planKey ? getEnvPlanByKey(billing.planKey as PlanName, interval)?.priceId : undefined;
    const plan = (billing.priceId ? await subscriptionRepository.getPlanByStripePrice(billing.priceId) : null)
      ?? (envPrice ? await subscriptionRepository.getPlanByStripePrice(envPrice) : null);
    const start = billing.currentPeriodStart ?? billing.trialStart ?? Math.floor(Date.now() / 1000);
    await subscriptionRepository.upsertSubscription(user.db_name, {
      user_id: String(user.id),
      plan_id: plan?.id ?? 0,
      stripe_subscription_id: billing.stripeSubscriptionId,
      stripe_customer_id: billing.stripeCustomerId,
      status: billing.stripeStatus as SubscriptionStatus,
      current_period_start: start,
      current_period_end: billing.currentPeriodEnd ?? start,
      trial_start: billing.trialStart,
      trial_end: billing.trialEnd,
      cancel_at_period_end: billing.cancelAtPeriodEnd,
      billing_interval: interval,
      amount: String(billing.amountCents),
      currency: billing.currency.toLowerCase(),
      metadata: JSON.stringify({ billed_by: 'estorefactory', plan_key: billing.planKey }),
    });
  }

  // A live plan reopens background fetching (and back-fills the gap) for an account the no-card gate had paused.
  await eventSeederService.reconcileFetchState(String(user.id))
    .catch((err: unknown) => logger.warn(`esf: reconcileFetchState failed userId=${user.id}: ${String(err)}`));
  return true;
}

/** A fresh access token for a stored refresh token. A failure is not fatal: the hourly token refresh tries again. */
async function accessTokenFor(refreshToken: string, clientId: string, clientSecret: string, label: string): Promise<string> {
  if (!clientId || !clientSecret) return '';
  try {
    return (await lwaRefresh({ refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret }, { label })).access_token;
  } catch (err) {
    logger.warn(`esf: ${label} failed, the token refresh worker will retry: ${err instanceof Error ? err.message : String(err)}`);
    return '';
  }
}

/**
 * Bid Bison's own (self-serve) Stripe subscription statuses that still bill, or can bill again. While a person has one,
 * eStore Factory must not start a second plan for them (they would pay twice). 'canceling' still runs to its period end.
 */
const LIVE_SELF_SERVE = new Set(['active', 'trialing', 'past_due', 'paused', 'canceling']);

type SelfServeRow = { billing_owner: string | null; stripe_status: string | null };
const hasLiveSelfServe = (row: SelfServeRow | undefined): boolean =>
  Boolean(row && row.billing_owner !== 'esf' && row.stripe_status && LIVE_SELF_SERVE.has(row.stripe_status));

const checkSchema = z.object({ sfUserId: z.string().min(1).max(64), email: z.string().email().max(255) });

export type SelfServeCheck = { selfServe: false } | { selfServe: true; status: string; renewalDate: number | null };

/** eStore Factory asks this before it starts a Bid Bison plan (POST /internal/v1/accounts/check). */
async function checkSelfServe(body: unknown): Promise<SelfServeCheck> {
  const parsed = checkSchema.safeParse(body);
  if (!parsed.success) throw new InternalRequestError(400, 'Invalid check request');
  // Already linked to this eStore Factory person: Bid Bison's own billing was handed over when it was linked.
  if (await esfAccountRepository.findBySfUserId(parsed.data.sfUserId)) return { selfServe: false };
  const byEmail = await esfAccountRepository.findByEmail(parsed.data.email);
  if (!byEmail || !hasLiveSelfServe(byEmail)) return { selfServe: false };
  return { selfServe: true, status: byEmail.stripe_status!, renewalDate: byEmail.stripe_renewal_date ?? null };
}

async function findOrCreateUser(input: z.infer<typeof accountSchema>['data']['user']): Promise<EsfUserRow> {
  const bySf = await esfAccountRepository.findBySfUserId(input.sfUserId);
  if (bySf) return bySf;
  const byEmail = await esfAccountRepository.findByEmail(input.email);
  if (byEmail) {
    if (byEmail.sf_user_id && byEmail.sf_user_id !== input.sfUserId) {
      throw new InternalRequestError(409, 'This email belongs to another eStore Factory account');
    }
    // Safety net behind eStore Factory's own check: never take over an account that Bid Bison is still billing itself.
    if (hasLiveSelfServe(byEmail)) {
      throw new InternalRequestError(409, 'This Bid Bison account still has its own subscription; it must end before eStore Factory can bill it');
    }
    await esfAccountRepository.link(byEmail.id, input.sfUserId);
    logger.info(`esf: linked existing userId=${byEmail.id} to an eStore Factory account`);
    return { ...byEmail, billing_owner: 'esf' };
  }
  return esfAccountRepository.create({ ...input, phone: input.phone ?? null });
}

export type ProvisionResult = { appUserRef: string; connected: string[]; skipped: Array<{ marketplaceId: string; reason: string }> };

async function provisionAccount(body: unknown): Promise<ProvisionResult> {
  const { data } = parse(accountSchema, body);
  let user = await findOrCreateUser(data.user);
  const userId = String(user.id);

  // The tenant DB, as at sign-up. Idempotent: an existing DB is left as it is.
  if (!user.db_name) {
    await dbProvisionerService.provisionUserDb(user.id, user.name);
    user = (await esfAccountRepository.findBySfUserId(data.user.sfUserId)) ?? user;
  }
  if (!user.db_name) throw new InternalRequestError(503, 'The account database is not ready yet');
  assertSafeDbName(user.db_name);
  const dbName = user.db_name;

  // The plan first: the marketplace cap below reads it.
  await applyBilling(user, data.billing);

  const cfg = await amazonAppConfig(dbName);
  const connected: string[] = [];
  const skipped: ProvisionResult['skipped'] = [];
  const known = (marketplaceId: string) => Boolean(getMarketplaceById(marketplaceId));

  // Seller Central: primary marketplace first, so it gets is_cogs_consider like the OAuth flow gives it.
  const spApi = [...data.amazon.spApi].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  for (const sp of spApi) {
    if (!known(sp.marketplaceId)) { skipped.push({ marketplaceId: sp.marketplaceId, reason: 'unknown marketplace' }); continue; }
    const accessToken = await accessTokenFor(sp.refreshToken, cfg.lwa_client_id, cfg.lwa_client_secret, 'SP-API token');
    await writeSpCredential(userId, dbName, {
      accessToken, refreshToken: sp.refreshToken, marketplaceId: sp.marketplaceId,
      sellerName: null, sellingPartnerId: sp.sellingPartnerId, isPrimary: sp.isPrimary,
    });
    connected.push(sp.marketplaceId);
  }

  // Advertising: one profile per marketplace, built the way saveAdProfile builds it from Amazon's profile list.
  const adsProfiles: Array<{ marketplaceId: string; profileId: string }> = [];
  const primary = new Set(spApi.filter((s) => s.isPrimary).map((s) => s.marketplaceId));
  const ads = [...data.amazon.ads].sort((a, b) => Number(primary.has(b.marketplaceId)) - Number(primary.has(a.marketplaceId)));
  for (const ad of ads) {
    if (!known(ad.marketplaceId)) { skipped.push({ marketplaceId: ad.marketplaceId, reason: 'unknown marketplace' }); continue; }
    const accessToken = await accessTokenFor(ad.refreshToken, cfg.advertising_client_id, cfg.advertising_client_secret, 'Ads token');
    let accountName = ad.accountName?.trim() || null;
    let accountType = ad.accountType?.trim() || null;
    if (!accountName || !accountType) {
      try {
        const fromAmazon = profileAccountInfo(
          await listAdvertisingProfiles(accessToken, cfg.advertising_client_id, getAdvertisingRegion(ad.marketplaceId)),
          ad.profileId,
        );
        accountName ??= fromAmazon.name;
        accountType ??= fromAmazon.type;
      } catch (err) {
        logger.warn(`esf: Ads profile name not read from Amazon userId=${userId} marketplace=${ad.marketplaceId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const credentialDetails = JSON.stringify({
      seller_id:           ad.accountInfoId,
      marketplace_id:      ad.marketplaceId,
      country_code:        ad.countryCode,
      currency_code:       ad.currencyCode,
      daily_budget:        0,
      time_zone:           ad.timezone,
      return_url:          cfg.advertising_return_url,
      access_token:        accessToken,
      refresh_token:       ad.refreshToken,
      seller_name:         accountName ?? user.name,
      seller_type:         accountType ?? '',
      client_id:           cfg.advertising_client_id,
      client_secret:       cfg.advertising_client_secret,
      token_type:          'bearer',
      access_token_expiry: String(Math.floor(Date.now() / 1000) + 3600),
      profile_id:          ad.profileId,
      region:              getAdvertisingRegion(ad.marketplaceId),
    });
    try {
      await writeAdsCredential(userId, dbName, { marketplaceId: ad.marketplaceId, profileId: ad.profileId, credentialDetails });
      adsProfiles.push({ marketplaceId: ad.marketplaceId, profileId: ad.profileId });
    } catch (err) {
      // Over the plan's marketplace limit, or the marketplace already has another profile: the rest still connect.
      const reason = err instanceof Error ? err.message : String(err);
      skipped.push({ marketplaceId: ad.marketplaceId, reason });
      logger.warn(`esf: Ads profile not connected userId=${userId} marketplace=${ad.marketplaceId}: ${reason}`);
    }
  }

  // The first fetch: registers the recurring jobs and seeds today's report events now, not at the next boot.
  await schedulerService.registerForUser(userId, dbName)
    .catch((err: unknown) => logger.warn(`esf: registerForUser failed userId=${userId}: ${err instanceof Error ? err.message : String(err)}`));
  for (const p of adsProfiles) {
    void amsSubscriptionService.ensureForProfile(userId, dbName, p.marketplaceId, p.profileId)
      .catch((err: unknown) => logger.warn(`esf: AMS subscribe failed userId=${userId}: ${String(err)}`));
  }
  for (const marketplaceId of new Set(adsProfiles.map((p) => p.marketplaceId))) {
    const mkt = getMarketplaceById(marketplaceId);
    await notifyAccountConnected(userId, dbName, 'eStore Factory', mkt?.name ?? marketplaceId, marketplaceId)
      .catch((err: unknown) => logger.warn(`esf: connect notification failed userId=${userId}: ${String(err)}`));
  }
  await refreshBrandNames(userId, dbName);

  logger.info(`esf: account ready userId=${userId} sp=${connected.length} ads=${adsProfiles.length} skipped=${skipped.length}`);
  return { appUserRef: userId, connected, skipped };
}

async function applyBillingState(body: unknown): Promise<{ applied: boolean }> {
  const { data } = parse(billingStateSchema, body);
  const user = await esfAccountRepository.findBySfUserId(data.sfUserId);
  // The account message has not arrived yet (it is sent first, but may still be retrying). 425 = eStore Factory tries again.
  if (!user) throw new InternalRequestError(425, 'Account not set up yet');
  return { applied: await applyBilling(user, data.billing) };
}

export const internalProvisioningService = { provisionAccount, applyBillingState, checkSelfServe };
