import { z } from 'zod';
import { esfAccountRepository, type EsfUserRow, type LinkOnlyResult } from '../repositories/esf-account.repository.js';
import { subscriptionRepository } from '../repositories/subscription.repository.js';
import { ensureDbPlans, getEnvPlanByKey } from '../lib/stripe-plans.js';
import { lwaRefresh } from '../utils/lwa-refresh.util.js';
import { getAdvertisingRegion, listAdvertisingProfiles } from '../utils/amazon-oauth.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { assertSafeDbName, getTenantPool } from '../lib/tenant-db.js';
import type { RowDataPacket } from 'mysql2/promise';
import { logger } from '../utils/logger.js';
import { dbProvisionerService } from './db-provisioner.service.js';
import { eventSeederService } from './event-seeder.service.js';
import { schedulerService } from './scheduler.service.js';
import { amsSubscriptionService } from './ams-subscription.service.js';
import {
  amazonAppConfig, notifyAccountConnected, refreshBrandNames, sellerQiOldConfigured, spSetForNewConnections, writeAdsCredential, writeSpCredential,
} from './user-setting.service.js';
import type { BillingInterval, PlanName, SubscriptionStatus } from '../types/advertising.types.js';
import type { SpCredentialSet } from './user-setting.service.js';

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
    // Missing only on a data-only push (central fetch): the person has no Bid Bison plan.
    billing: billingSchema.optional(),
    // Central fetch: fetch this person's Ads for eStore Factory, but they are not a Bid Bison customer (no plan, no
    // emails, not in the admin lists). A later push without it makes the account their own.
    dataOnly: z.boolean().optional(),
    amazon: z.object({
      spApi: z.array(z.object({
        country: z.string().max(8),
        marketplaceId: z.string().max(32),
        isPrimary: z.boolean().default(false),
        sellingPartnerId: z.string().max(128).nullable(),
        refreshToken: token,
        // Which client made the token (missing = SellerQI's original one): old = SellerQI's original, new = the shared
        // new client, bidbison = Bid Bison's own (a moved customer's own connection, handed back after the move).
        credentials: z.enum(['old', 'new', 'bidbison']).default('old'),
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
  // Linked to this eStore Factory person: their own row decides. A push link hands billing over (billing_owner 'esf');
  // the sign-in move (accounts/link) does not, so a moved customer who pays Bid Bison directly is still self-serve.
  const bySf = await esfAccountRepository.findBySfUserId(parsed.data.sfUserId);
  const byEmail = await esfAccountRepository.findByEmail(bySf ? bySf.email : parsed.data.email);
  if (!byEmail || !hasLiveSelfServe(byEmail)) return { selfServe: false };
  return { selfServe: true, status: byEmail.stripe_status!, renewalDate: byEmail.stripe_renewal_date ?? null };
}

async function findOrCreateUser(input: z.infer<typeof accountSchema>['data']['user'], dataOnly = false): Promise<EsfUserRow> {
  const bySf = await esfAccountRepository.findBySfUserId(input.sfUserId);
  if (bySf) return bySf;
  const byEmail = await esfAccountRepository.findByEmail(input.email);
  if (byEmail) {
    if (byEmail.sf_user_id && byEmail.sf_user_id !== input.sfUserId) {
      throw new InternalRequestError(409, 'This email belongs to another eStore Factory account');
    }
    // A data-only push only fetches data for eStore Factory. It never takes over someone's own Bid Bison account found by
    // email (that would move their sign-in and billing to eStore Factory without a plan); the person is linked by the move
    // (accounts/link) or by starting a plan.
    if (dataOnly) {
      throw new InternalRequestError(409, 'This email has its own Bid Bison account; a data-only push does not take it over');
    }
    // Safety net behind eStore Factory's own check: never take over an account that Bid Bison is still billing itself.
    if (hasLiveSelfServe(byEmail)) {
      throw new InternalRequestError(409, 'This Bid Bison account still has its own subscription; it must end before eStore Factory can bill it');
    }
    await esfAccountRepository.link(byEmail.id, input.sfUserId);
    logger.info(`esf: linked existing userId=${byEmail.id} to an eStore Factory account`);
    return { ...byEmail, billing_owner: 'esf' };
  }
  // Only a new row is ever data-only: an account that already exists here is someone's own.
  return esfAccountRepository.create({ ...input, phone: input.phone ?? null, dataOnly });
}

/**
 * The marketplaces a push sends the "account connected" emails for: those connected for the first time by this push, or
 * all of them when the push made a data-only account the person's own. `already` null (unreadable) = none.
 */
export function connectedEmailMarkets(pushed: string[], already: Set<string> | null, activated: boolean): string[] {
  const markets = [...new Set(pushed)];
  if (activated) return markets;
  return already === null ? [] : markets.filter((m) => !already.has(m));
}

export type ProvisionResult = {
  appUserRef: string; connected: string[]; skipped: Array<{ marketplaceId: string; reason: string }>;
  dataOnly?: boolean; activated?: boolean;
};

type PushedAd = z.infer<typeof accountSchema>['data']['amazon']['ads'][number];

/**
 * Each pushed Ads token with a fresh access token and the profile's details. A detail SellerQI did not send (seller id,
 * name, type, currency, time zone, country) is read from Amazon's profile list, once per token and region. A failed
 * lookup is logged and the connection is saved with what was sent: missing details never block it.
 */
async function withProfileDetails(userId: string, ads: PushedAd[], clientId: string, clientSecret: string): Promise<Array<{ ad: PushedAd; accessToken: string }>> {
  const lists = new Map<string, Promise<unknown[]>>();
  const out: Array<{ ad: PushedAd; accessToken: string }> = [];
  for (const pushed of ads) {
    const accessToken = await accessTokenFor(pushed.refreshToken, clientId, clientSecret, 'Ads token');
    let ad = pushed;
    if (!ad.accountInfoId || !ad.currencyCode || !ad.timezone || !ad.accountType || !ad.accountName) {
      const region = getAdvertisingRegion(ad.marketplaceId);
      const key = `${region}|${ad.refreshToken}`;
      if (!lists.has(key)) lists.set(key, listAdvertisingProfiles(accessToken, clientId, region));
      try {
        const found = profileDetails(await lists.get(key)!, ad.profileId);
        if (found) {
          ad = {
            ...ad,
            accountInfoId: ad.accountInfoId ?? found.accountInfoId,
            accountName:   ad.accountName?.trim() || found.accountName,
            accountType:   ad.accountType?.trim() || found.accountType,
            currencyCode:  ad.currencyCode ?? found.currencyCode,
            timezone:      ad.timezone ?? found.timezone,
            countryCode:   ad.countryCode ?? found.countryCode,
          } as PushedAd;
        } else {
          logger.warn(`esf: Ads profile ${ad.profileId} not in Amazon's profile list userId=${userId}; saved with the details sent`);
        }
      } catch (err) {
        logger.warn(`esf: Ads profile details not read userId=${userId} profile=${ad.profileId}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    out.push({ ad, accessToken });
  }
  return out;
}

/** One profile's details from Amazon's /v2/profiles answer (pure). */
export function profileDetails(list: unknown[], profileId: string): {
  accountInfoId: string | null; accountName: string | null; accountType: string | null;
  currencyCode: string | null; timezone: string | null; countryCode: string | null;
} | null {
  const p = (Array.isArray(list) ? list : []).find((x) => x && typeof x === 'object' && String((x as Record<string, unknown>)['profileId']) === String(profileId)) as Record<string, unknown> | undefined;
  if (!p) return null;
  const info = (p['accountInfo'] && typeof p['accountInfo'] === 'object' ? p['accountInfo'] : {}) as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === 'string' && v ? v : null);
  return {
    accountInfoId: str(info['id']), accountName: str(info['name']), accountType: str(info['type']),
    currencyCode: str(p['currencyCode']), timezone: str(p['timezone']), countryCode: str(p['countryCode']),
  };
}

async function provisionAccount(body: unknown): Promise<ProvisionResult> {
  const { data } = parse(accountSchema, body);
  const wantsDataOnly = data.dataOnly === true;
  if (!wantsDataOnly && !data.billing) throw new InternalRequestError(400, 'billing is required');
  let user = await findOrCreateUser(data.user, wantsDataOnly);
  const userId = String(user.id);
  // A data-only account getting a real push (the person picked Bid Bison): it becomes their own, with emails and lists.
  const activated = !wantsDataOnly && Number(user.data_only) === 1 && await esfAccountRepository.convertDataOnly(user.id);
  if (activated) { user = { ...user, data_only: 0 }; logger.info(`esf: data-only userId=${userId} is now a customer account`); }
  const dataOnly = Number(user.data_only) === 1;

  // Data-only with no Ads to fetch: nothing to do yet, and no tenant DB is made for it.
  if (dataOnly && !user.db_name && data.amazon.ads.length === 0) {
    logger.info(`esf: data-only userId=${userId} has no Ads yet; account kept without a database`);
    return { appUserRef: userId, connected: [], skipped: [], dataOnly: true };
  }

  // The tenant DB, as at sign-up. Idempotent: an existing DB is left as it is.
  if (!user.db_name) {
    await dbProvisionerService.provisionUserDb(user.id, user.name);
    user = (await esfAccountRepository.findBySfUserId(data.user.sfUserId)) ?? user;
  }
  if (!user.db_name) throw new InternalRequestError(503, 'The account database is not ready yet');
  assertSafeDbName(user.db_name);
  const dbName = user.db_name;

  // The plan first: the marketplace cap below reads it. A data-only push has none (no cap: see assertCanConnectMarketplace).
  if (data.billing) await applyBilling(user, data.billing);

  const cfg = await amazonAppConfig(dbName);
  const connected: string[] = [];
  const skipped: ProvisionResult['skipped'] = [];
  const known = (marketplaceId: string) => Boolean(getMarketplaceById(marketplaceId));

  // Seller Central: primary marketplace first, so it gets is_cogs_consider like the OAuth flow gives it.
  const spApi = [...data.amazon.spApi].sort((a, b) => Number(b.isPrimary) - Number(a.isPrimary));
  // A token refreshes only with the client that made it: SellerQI marks each one old (SellerQI's original client,
  // not Bid Bison's) or new (the shared new client). Checked for every token before anything is written.
  const setOf = (credentials: 'old' | 'new' | 'bidbison'): SpCredentialSet =>
    (credentials === 'new' ? 'new' : credentials === 'bidbison' ? 'old' : 'sellerqi-old');
  for (const sp of spApi) {
    if (!known(sp.marketplaceId)) continue;
    if (sp.credentials === 'new' && spSetForNewConnections() !== 'new') {
      throw new InternalRequestError(503, 'A Seller Central token made with the new SP-API credentials was sent, but LWA_NEW_CLIENT_ID / LWA_NEW_CLIENT_SECRET are not set here');
    }
    if (sp.credentials === 'old' && !sellerQiOldConfigured()) {
      throw new InternalRequestError(503, "A Seller Central token made with SellerQI's original SP-API credentials was sent, but SELLERQI_OLD_LWA_CLIENT_ID / SELLERQI_OLD_LWA_CLIENT_SECRET are not set here");
    }
  }
  // Advertising tokens first, with the profile's details. SellerQI has them only for connections made through its new
  // onboarding; for older ones Amazon's profile list fills them in (seller id, name, currency, time zone), and a seller
  // profile's account id is also the Selling Partner id the Seller Central row needs (Buy Box alert).
  const adsReady = await withProfileDetails(userId, data.amazon.ads.filter((ad) => known(ad.marketplaceId)), cfg.advertising_client_id, cfg.advertising_client_secret);
  const sellerOf = new Map(adsReady.filter((a) => a.ad.accountType === 'seller' && a.ad.accountInfoId)
    .map((a) => [a.ad.marketplaceId, { id: a.ad.accountInfoId as string, name: a.ad.accountName }]));

  for (const sp of spApi) {
    if (!known(sp.marketplaceId)) { skipped.push({ marketplaceId: sp.marketplaceId, reason: 'unknown marketplace' }); continue; }
    const fromAds = sellerOf.get(sp.marketplaceId);
    const set = setOf(sp.credentials);
    const spCfg = await amazonAppConfig(dbName, set);
    const accessToken = await accessTokenFor(sp.refreshToken, spCfg.lwa_client_id, spCfg.lwa_client_secret, 'SP-API token');
    await writeSpCredential(userId, dbName, {
      accessToken, refreshToken: sp.refreshToken, marketplaceId: sp.marketplaceId,
      sellerName: fromAds?.name ?? null, sellingPartnerId: sp.sellingPartnerId ?? fromAds?.id ?? null, isPrimary: sp.isPrimary,
      credentials: set,
    });
    connected.push(sp.marketplaceId);
  }

  // Marketplaces already connected to Ads before this push: a push repeats for the same account (token refresh, a new
  // marketplace, the move), and only a newly connected marketplace gets the "account connected" emails. Unreadable =
  // treated as all already connected (no emails), never as a reason to send them again.
  const alreadyConnected = await (async () => {
    try {
      const [rows] = await getTenantPool(dbName).query<RowDataPacket[]>(
        `SELECT DISTINCT marketplace_id FROM user_credentials
          WHERE deleted_at IS NULL AND status = 1 AND credential_type = 'Advertising-API'`,
      );
      return new Set(rows.map((r) => String(r['marketplace_id'])));
    } catch {
      return null;
    }
  })();

  // Advertising: one profile per marketplace, built the way saveAdProfile builds it from Amazon's profile list.
  const adsProfiles: Array<{ marketplaceId: string; profileId: string }> = [];
  const primary = new Set(spApi.filter((s) => s.isPrimary).map((s) => s.marketplaceId));
  for (const ad of data.amazon.ads) {
    if (!known(ad.marketplaceId)) skipped.push({ marketplaceId: ad.marketplaceId, reason: 'unknown marketplace' });
  }
  const ads = [...adsReady].sort((a, b) => Number(primary.has(b.ad.marketplaceId)) - Number(primary.has(a.ad.marketplaceId)));
  for (const { ad, accessToken } of ads) {
    // Blank counts as missing (main's fix); withProfileDetails has already read Amazon's list for anything not sent.
    const accountName = ad.accountName?.trim() || null;
    const accountType = ad.accountType?.trim() || null;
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
  // Emailed: marketplaces this push connected for the first time, or every one when this push made a data-only account
  // the person's own (their Bid Bison start).
  const newlyConnected = connectedEmailMarkets(adsProfiles.map((p) => p.marketplaceId), alreadyConnected, activated);
  for (const marketplaceId of dataOnly ? [] : newlyConnected) {
    const mkt = getMarketplaceById(marketplaceId);
    await notifyAccountConnected(userId, dbName, 'eStore Factory', mkt?.name ?? marketplaceId, marketplaceId)
      .catch((err: unknown) => logger.warn(`esf: connect notification failed userId=${userId}: ${String(err)}`));
  }
  await refreshBrandNames(userId, dbName);

  logger.info(`esf: account ready userId=${userId} sp=${connected.length} ads=${adsProfiles.length} skipped=${skipped.length}`);
  return { appUserRef: userId, connected, skipped, ...(dataOnly ? { dataOnly: true } : {}), ...(activated ? { activated: true } : {}) };
}

async function applyBillingState(body: unknown): Promise<{ applied: boolean }> {
  const { data } = parse(billingStateSchema, body);
  const user = await esfAccountRepository.findBySfUserId(data.sfUserId);
  // The account message has not arrived yet (it is sent first, but may still be retrying). 425 = eStore Factory tries again.
  if (!user) throw new InternalRequestError(425, 'Account not set up yet');
  // A data-only account has no Bid Bison plan; its billing arrives with the push that makes it the person's own.
  if (Number(user.data_only) === 1) return { applied: false };
  return { applied: await applyBilling(user, data.billing) };
}

const exportSchema = z.object({
  afterId: z.number().int().min(0).default(0),
  limit: z.number().int().min(1).max(100).default(100),
});

export type MoveAccount = {
  appUserRef: string; email: string; name: string; firstName: string; lastName: string; countryCode: string | null;
  passwordHash: string; userType: number; sfUserId: string | null; billingOwner: string | null;
  stripeStatus: string | null; paysBidBison: boolean;
};

/**
 * The accounts that move to eStore Factory's one sign-in (POST /internal/v1/accounts/export), a page at a time.
 * Carries the bcrypt hash so the person keeps their password: only over this signed internal call, never logged.
 */
async function exportAccounts(body: unknown): Promise<{ accounts: MoveAccount[]; nextAfterId: number | null }> {
  const parsed = exportSchema.safeParse(body ?? {});
  if (!parsed.success) throw new InternalRequestError(400, 'Invalid export request');
  const { afterId, limit } = parsed.data;
  const rows = await esfAccountRepository.listForMove(afterId, limit);
  const accounts = rows.filter((r) => r.password && r.email).map((r) => ({
    appUserRef: String(r.id),
    email: r.email.trim().toLowerCase(),
    name: r.name ?? '',
    firstName: r.first_name?.trim() ?? '',
    lastName: r.last_name?.trim() ?? '',
    countryCode: r.country_code || null,
    passwordHash: r.password,
    userType: Number(r.user_type),
    sfUserId: r.sf_user_id || null,
    billingOwner: r.billing_owner || null,
    stripeStatus: r.stripe_status || null,
    paysBidBison: hasLiveSelfServe(r),
  }));
  return { accounts, nextAfterId: rows.length === limit ? rows[rows.length - 1]!.id : null };
}

const linkOnlySchema = z.object({
  appUserRef: z.string().regex(/^\d{1,12}$/),
  email: z.string().email().max(255),
  sfUserId: z.string().min(1).max(36),
});

const LINK_REFUSED: Partial<Record<LinkOnlyResult, [number, string]>> = {
  not_found: [404, 'No such account'],
  email_mismatch: [409, 'The email does not match this account'],
  other_account: [409, 'This account is linked to another eStore Factory person'],
  sf_in_use: [409, 'This eStore Factory person is linked to another account'],
};

/** Links a moved account to its eStore Factory person (POST /internal/v1/accounts/link). Billing is not touched. */
async function linkAccount(body: unknown): Promise<{ linked: boolean; already: boolean }> {
  const parsed = linkOnlySchema.safeParse(body);
  if (!parsed.success) throw new InternalRequestError(400, 'Invalid link request');
  const { appUserRef, email, sfUserId } = parsed.data;
  const result = await esfAccountRepository.linkOnly(Number(appUserRef), email, sfUserId);
  const refused = LINK_REFUSED[result];
  if (refused) throw new InternalRequestError(refused[0], refused[1]);
  if (result === 'linked') logger.info(`esf: moved userId=${appUserRef} to eStore Factory sign-in`);
  return { linked: result === 'linked', already: result === 'already' };
}

const closeSchema = z.object({ sfUserId: z.string().min(1).max(36) });

/**
 * eStore Factory deleted the person: stop fetching. Only a data-only account (central fetch, never a Bid Bison customer) is
 * closed; a customer's own account is left alone. Takes the outbox wrapper ({ data }) or the bare body.
 */
async function closeAccount(body: unknown): Promise<{ closed: boolean; reason?: 'unknown' | 'customer' }> {
  const raw = (body && typeof body === 'object' && 'data' in body) ? (body as { data: unknown }).data : body;
  const parsed = closeSchema.safeParse(raw);
  if (!parsed.success) throw new InternalRequestError(400, 'Invalid close request');
  const row = await esfAccountRepository.findBySfUserId(parsed.data.sfUserId);
  if (!row) return { closed: false, reason: 'unknown' };
  if (Number(row.data_only ?? 0) !== 1) return { closed: false, reason: 'customer' };
  const closed = await esfAccountRepository.closeDataOnly(row.id);
  if (closed) logger.info(`esf: closed data-only userId=${row.id} (eStore Factory deleted the person)`);
  return { closed: true };
}

const servedSchema = z.object({ sfUserId: z.string().min(1).max(36), served: z.boolean() });

/**
 * eStore Factory starts (served true) or stops serving a linked account: its SellerQI user is Pro with a working Ads
 * connection, so SellerQI reads its Ads from Bid Bison. While served, its reports are fetched whatever its Bid Bison plan
 * says (isReportFetchAllowedRow); a paused account is re-opened with the 60-day back-fill (reconcileFetchState), and one
 * that loses the mark and has no live plan of its own is paused again. Run in the background: the answer never waits on
 * the seeding. An unknown person is not an error (nothing to do), so eStore Factory's outbox does not retry it.
 * Takes the outbox wrapper ({ data }) or the bare body.
 */
async function setServed(body: unknown): Promise<{ applied: boolean; changed?: boolean; reason?: 'unknown' }> {
  const raw = (body && typeof body === 'object' && 'data' in body) ? (body as { data: unknown }).data : body;
  const parsed = servedSchema.safeParse(raw);
  if (!parsed.success) throw new InternalRequestError(400, 'Invalid served request');
  const row = await esfAccountRepository.findBySfUserId(parsed.data.sfUserId);
  if (!row) return { applied: false, reason: 'unknown' };
  const changed = await esfAccountRepository.setServed(row.id, parsed.data.served);
  if (changed) logger.info(`esf: userId=${row.id} ${parsed.data.served ? 'is now' : 'is no longer'} served by eStore Factory`);
  void eventSeederService.reconcileFetchState(String(row.id))
    .catch((err) => logger.warn(`esf: fetch state not updated userId=${row.id}: ${String(err)}`));
  return { applied: true, changed };
}

const connectionsSchema = z.object({
  appUserRef: z.string().regex(/^\d{1,12}$/),
  sfUserId: z.string().min(1).max(36),
});

/** Which client made a stored SP-API token, in SellerQI's words: its own clients are old / new, Bid Bison's is bidbison. */
export function spMarkerOf(clientId: string): 'old' | 'new' | 'bidbison' {
  const id = clientId.trim();
  if (id && id === (process.env['LWA_NEW_CLIENT_ID'] ?? '').trim()) return 'new';
  if (id && id === (process.env['SELLERQI_OLD_LWA_CLIENT_ID'] ?? '').trim()) return 'old';
  return 'bidbison';
}

export type MovedSpConnection = {
  marketplaceId: string; countryCode: string | null; sellingPartnerId: string | null; sellerName: string | null;
  refreshToken: string; credentials: 'old' | 'new' | 'bidbison'; isPrimary: boolean; needsReconnect: boolean;
};
export type MovedAdsConnection = {
  marketplaceId: string; countryCode: string | null; profileId: string; currencyCode: string | null; timezone: string | null;
  accountInfoId: string | null; accountName: string | null; accountType: string | null; refreshToken: string; needsReconnect: boolean;
};

/** The pure part of exportConnections: the live credential rows of a tenant DB, in the shape SellerQI stores. */
export function connectionsOf(rows: RowDataPacket[]): { spApi: MovedSpConnection[]; ads: MovedAdsConnection[] } {
  const spApi: MovedSpConnection[] = [];
  const ads: MovedAdsConnection[] = [];
  const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : typeof v === 'number' ? String(v) : null);
  for (const row of rows) {
    if (Number(row['status']) !== 1 || row['deleted_at']) continue;
    let d: Record<string, unknown> = {};
    try { d = JSON.parse(String(row['credential_details'] ?? '{}')) ?? {}; } catch { continue; }
    const refreshToken = text(d['refresh_token']);
    const marketplaceId = text(row['marketplace_id']);
    if (!refreshToken || !marketplaceId) continue;
    const mkt = getMarketplaceById(marketplaceId);
    const needsReconnect = row['reconnect_required_at'] != null;
    if (row['credential_type'] === 'SP-API') {
      spApi.push({
        marketplaceId, countryCode: mkt?.country_code ?? null,
        sellingPartnerId: text(d['selling_partner_id']) ?? text(row['profile_id']), sellerName: text(d['seller_name']),
        refreshToken, credentials: spMarkerOf(text(d['client_id']) ?? ''), isPrimary: Number(row['is_cogs_consider']) === 1, needsReconnect,
      });
    } else if (row['credential_type'] === 'Advertising-API') {
      const profileId = text(row['profile_id']) ?? text(d['profile_id']);
      if (!profileId) continue;
      ads.push({
        marketplaceId, countryCode: text(d['country_code']) ?? mkt?.country_code ?? null, profileId,
        currencyCode: text(d['currency_code']) ?? mkt?.currency_code ?? null, timezone: text(d['time_zone']),
        accountInfoId: text(d['seller_id']), accountName: text(d['seller_name']), accountType: text(d['seller_type']),
        refreshToken, needsReconnect,
      });
    }
  }
  return { spApi, ads };
}

/**
 * A moved customer's Amazon connections (Seller Central and Advertising), so eStore Factory can offer its dashboard
 * without asking them to connect Amazon again. Only for an account already linked to that eStore Factory person.
 * The answer carries refresh tokens: never log it.
 */
async function exportConnections(body: unknown): Promise<{ spApi: MovedSpConnection[]; ads: MovedAdsConnection[] }> {
  const parsed = connectionsSchema.safeParse(body);
  if (!parsed.success) throw new InternalRequestError(400, 'Invalid connections request');
  const row = await esfAccountRepository.findBySfUserId(parsed.data.sfUserId);
  if (!row || row.id !== Number(parsed.data.appUserRef)) throw new InternalRequestError(404, 'No Bid Bison account is linked to this person');
  if (!row.db_name) return { spApi: [], ads: [] };
  assertSafeDbName(row.db_name);
  // Read errors are not swallowed: an unreadable tenant must not look like "no connections".
  const [rows] = await getTenantPool(row.db_name).query<RowDataPacket[]>(
    `SELECT credential_type, credential_details, marketplace_id, profile_id, status, is_cogs_consider, reconnect_required_at, deleted_at
       FROM user_credentials WHERE deleted_at IS NULL AND status = 1 AND credential_type IN ('SP-API', 'Advertising-API') ORDER BY id`,
  );
  return connectionsOf(rows);
}

export const internalProvisioningService = { provisionAccount, applyBillingState, checkSelfServe, exportAccounts, linkAccount, exportConnections, closeAccount, setServed };
