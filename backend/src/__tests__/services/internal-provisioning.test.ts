/**
 * The eStore Factory account push: creates (or links) the user, applies the plan, stores SP-API and Ads credentials
 * and starts the first fetch; billing messages are applied only when newer than the last one.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/esf-account.repository.js', () => ({
  esfAccountRepository: { findBySfUserId: vi.fn(), findByEmail: vi.fn(), link: vi.fn(), create: vi.fn(), applyBilling: vi.fn() },
}));
vi.mock('../../repositories/subscription.repository.js', () => ({
  subscriptionRepository: { getPlanByStripePrice: vi.fn(async () => ({ id: 7 })), upsertSubscription: vi.fn() },
}));
vi.mock('../../lib/stripe-plans.js', () => ({ ensureDbPlans: vi.fn(async () => undefined), getEnvPlanByKey: vi.fn(() => null) }));
vi.mock('../../utils/lwa-refresh.util.js', () => ({ lwaRefresh: vi.fn(async () => ({ access_token: 'Atza|fresh' })) }));
vi.mock('../../utils/amazon-oauth.js', async (orig) => ({
  ...(await orig<typeof import('../../utils/amazon-oauth.js')>()),
  listAdvertisingProfiles: vi.fn(async () => []),
}));
vi.mock('../../services/db-provisioner.service.js', () => ({ dbProvisionerService: { provisionUserDb: vi.fn() } }));
vi.mock('../../services/event-seeder.service.js', () => ({ eventSeederService: { reconcileFetchState: vi.fn(async () => true) } }));
vi.mock('../../services/scheduler.service.js', () => ({ schedulerService: { registerForUser: vi.fn(async () => undefined) } }));
vi.mock('../../services/ams-subscription.service.js', () => ({ amsSubscriptionService: { ensureForProfile: vi.fn(async () => undefined) } }));
vi.mock('../../services/user-setting.service.js', () => ({
  amazonAppConfig: vi.fn(async () => ({
    lwa_client_id: 'lwa-id', lwa_client_secret: 'lwa-secret', advertising_client_id: 'ads-id', advertising_client_secret: 'ads-secret', advertising_return_url: 'https://x/callbackads',
  })),
  notifyAccountConnected: vi.fn(async () => undefined),
  refreshBrandNames: vi.fn(async () => undefined),
  writeAdsCredential: vi.fn(async () => undefined),
  writeSpCredential: vi.fn(async () => undefined),
}));

const { esfAccountRepository: repo } = await import('../../repositories/esf-account.repository.js');
const { subscriptionRepository } = await import('../../repositories/subscription.repository.js');
const { dbProvisionerService } = await import('../../services/db-provisioner.service.js');
const { schedulerService } = await import('../../services/scheduler.service.js');
const { eventSeederService } = await import('../../services/event-seeder.service.js');
const settings = await import('../../services/user-setting.service.js');
const oauth = await import('../../utils/amazon-oauth.js');
const { internalProvisioningService: svc, InternalRequestError, profileAccountInfo } = await import('../../services/internal-provisioning.service.js');

const T = 1_780_000_000;
const billing = (over: Record<string, unknown> = {}) => ({
  seq: 42, paymentStatus: 'trialing', renewalDate: T + 14 * 86400, planKey: 'growth', priceId: 'price_growth', interval: 'month',
  stripeSubscriptionId: 'sub_1', stripeCustomerId: 'cus_1', stripeStatus: 'trialing', amountCents: 7900, currency: 'USD',
  currentPeriodStart: T, currentPeriodEnd: T + 14 * 86400, trialStart: T, trialEnd: T + 14 * 86400, cancelAtPeriodEnd: false, canceledAt: null, ...over,
});
const push = (over: Record<string, unknown> = {}) => ({
  id: 'o1', type: 'account.provision', seq: 42,
  data: {
    user: { sfUserId: 'esf-u1', email: 'ada@example.com', firstName: 'Ada', lastName: 'Lovelace', phone: '+1 555' },
    billing: billing(),
    amazon: {
      spApi: [
        { country: 'CA', region: 'NA', marketplaceId: 'A2EUQ1WTGCTBG2', isPrimary: false, sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|sp-token-1' },
        { country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', isPrimary: true, sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|sp-token-1' },
      ],
      ads: [{
        country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', profileId: '111', countryCode: 'US', currencyCode: 'USD', timezone: 'America/Los_Angeles',
        accountInfoId: 'ENTITY1', accountName: 'My Brand', accountType: 'seller', refreshToken: 'Atzr|ads-token-1',
      }],
    },
    ...over,
  },
});
const row = { id: 501, name: 'Ada Lovelace', email: 'ada@example.com', db_name: 'esf_db_abc_ada', billing_owner: 'esf' };

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(repo.applyBilling).mockResolvedValue(true);
});

describe('account push', () => {
  it('creates the user, applies the plan, stores the credentials (primary first) and starts the first fetch', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValueOnce(undefined).mockResolvedValue({ ...row });
    vi.mocked(repo.findByEmail).mockResolvedValue(undefined);
    vi.mocked(repo.create).mockResolvedValue({ ...row, db_name: null });

    const result = await svc.provisionAccount(push());

    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ sfUserId: 'esf-u1', email: 'ada@example.com' }));
    expect(dbProvisionerService.provisionUserDb).toHaveBeenCalledWith(501, 'Ada Lovelace');
    expect(repo.applyBilling).toHaveBeenCalledWith(501, 42, { stripeStatus: 'trialing', renewalDate: T + 14 * 86400, cardOnFile: true });
    expect(subscriptionRepository.upsertSubscription).toHaveBeenCalledWith('esf_db_abc_ada', expect.objectContaining({ plan_id: 7, stripe_subscription_id: 'sub_1', status: 'trialing' }));
    expect(eventSeederService.reconcileFetchState).toHaveBeenCalledWith('501');

    const sp = vi.mocked(settings.writeSpCredential).mock.calls.map((c) => c[2]);
    expect(sp.map((c) => c.marketplaceId)).toEqual(['ATVPDKIKX0DER', 'A2EUQ1WTGCTBG2']);
    expect(sp[0]).toMatchObject({ accessToken: 'Atza|fresh', refreshToken: 'Atzr|sp-token-1', isPrimary: true });

    const ads = vi.mocked(settings.writeAdsCredential).mock.calls[0]![2];
    expect(ads.profileId).toBe('111');
    expect(JSON.parse(ads.credentialDetails)).toMatchObject({
      profile_id: '111', seller_id: 'ENTITY1', time_zone: 'America/Los_Angeles', refresh_token: 'Atzr|ads-token-1', client_id: 'ads-id', region: 'na', seller_name: 'My Brand',
    });

    expect(schedulerService.registerForUser).toHaveBeenCalledWith('501', 'esf_db_abc_ada');
    expect(result).toEqual({ appUserRef: '501', connected: ['ATVPDKIKX0DER', 'A2EUQ1WTGCTBG2'], skipped: [] });
  });

  it('a repeated push finds the same user and creates nothing new', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    await svc.provisionAccount(push());
    expect(repo.create).not.toHaveBeenCalled();
    expect(dbProvisionerService.provisionUserDb).not.toHaveBeenCalled();
  });

  it('links an existing Bid Bison account with the same email, but never one tied to another eStore Factory person', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue(undefined);
    vi.mocked(repo.findByEmail).mockResolvedValue({ ...row, sf_user_id: null, stripe_status: null, stripe_renewal_date: null });
    await svc.provisionAccount(push());
    expect(repo.link).toHaveBeenCalledWith(501, 'esf-u1');

    vi.mocked(repo.findByEmail).mockResolvedValue({ ...row, sf_user_id: 'esf-someone-else', stripe_status: null, stripe_renewal_date: null });
    await expect(svc.provisionAccount(push())).rejects.toMatchObject({ status: 409 });
  });

  it('refuses to link an account Bid Bison is still billing itself (so the person is not charged twice)', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue(undefined);
    vi.mocked(repo.findByEmail).mockResolvedValue({ ...row, billing_owner: null, sf_user_id: null, stripe_status: 'active', stripe_renewal_date: T });
    await expect(svc.provisionAccount(push())).rejects.toMatchObject({ status: 409 });
    expect(repo.link).not.toHaveBeenCalled();

    vi.mocked(repo.findByEmail).mockResolvedValue({ ...row, billing_owner: null, sf_user_id: null, stripe_status: 'canceled', stripe_renewal_date: null });
    await svc.provisionAccount(push());
    expect(repo.link).toHaveBeenCalledWith(501, 'esf-u1');
  });

  it('an Ads profile over the plan limit is skipped, the rest still connects', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    vi.mocked(settings.writeAdsCredential).mockRejectedValueOnce(new Error('Marketplace limit reached'));
    const result = await svc.provisionAccount(push());
    expect(result.skipped).toEqual([{ marketplaceId: 'ATVPDKIKX0DER', reason: 'Marketplace limit reached' }]);
    expect(schedulerService.registerForUser).toHaveBeenCalled();
  });

  it('reads the brand and Seller / Vendor from Amazon when the push leaves them out (Ankan Mandal, Dec 2026)', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    vi.mocked(oauth.listAdvertisingProfiles).mockResolvedValueOnce([
      { profileId: 999, accountInfo: { name: 'Other', type: 'vendor' } },
      { profileId: 111, accountInfo: { name: 'RS Industries LLC', type: 'seller' } },
    ]);
    const p = push();
    Object.assign((p.data as { amazon: { ads: Record<string, unknown>[] } }).amazon.ads[0]!, { accountName: null, accountType: null });
    await svc.provisionAccount(p);
    expect(oauth.listAdvertisingProfiles).toHaveBeenCalledWith('Atza|fresh', 'ads-id', 'na');
    expect(JSON.parse(vi.mocked(settings.writeAdsCredential).mock.calls[0]![2].credentialDetails))
      .toMatchObject({ seller_name: 'RS Industries LLC', seller_type: 'seller' });
  });

  it('does not ask Amazon when the push names them, and a failed read falls back as before', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    await svc.provisionAccount(push());
    expect(oauth.listAdvertisingProfiles).not.toHaveBeenCalled();

    vi.mocked(oauth.listAdvertisingProfiles).mockRejectedValueOnce(new Error('HTTP 401'));
    const p = push();
    Object.assign((p.data as { amazon: { ads: Record<string, unknown>[] } }).amazon.ads[0]!, { accountName: null, accountType: null });
    vi.mocked(settings.writeAdsCredential).mockClear();
    await svc.provisionAccount(p);
    expect(JSON.parse(vi.mocked(settings.writeAdsCredential).mock.calls[0]![2].credentialDetails))
      .toMatchObject({ seller_name: 'Ada Lovelace', seller_type: '' });
  });

  it('profileAccountInfo picks the profile by id and ignores blanks', () => {
    expect(profileAccountInfo([{ profileId: '1', accountInfo: { name: ' B ', type: 'Vendor' } }], '1')).toEqual({ name: 'B', type: 'vendor' });
    expect(profileAccountInfo([{ profileId: '1', accountInfo: { name: '' } }], '1')).toEqual({ name: null, type: null });
    expect(profileAccountInfo([], '1')).toEqual({ name: null, type: null });
  });

  it('refuses a malformed body with 400 (eStore Factory does not retry it)', async () => {
    const bad = push();
    (bad.data as { user: { email: string } }).user.email = 'not-an-email';
    await expect(svc.provisionAccount(bad)).rejects.toBeInstanceOf(InternalRequestError);
    await expect(svc.provisionAccount(bad)).rejects.toMatchObject({ status: 400 });
    expect(repo.create).not.toHaveBeenCalled();
  });
});

describe('self-serve check (asked before eStore Factory starts a plan)', () => {
  const ask = { sfUserId: 'esf-u1', email: 'ada@example.com' };
  it('reports a live Bid Bison subscription found by email', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue(undefined);
    for (const status of ['active', 'trialing', 'past_due', 'paused', 'canceling']) {
      vi.mocked(repo.findByEmail).mockResolvedValue({ ...row, billing_owner: null, sf_user_id: null, stripe_status: status, stripe_renewal_date: T });
      expect(await svc.checkSelfServe(ask)).toEqual({ selfServe: true, status, renewalDate: T });
    }
  });
  it('is clear for no account, an ended subscription, or an account eStore Factory already bills', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue(undefined);
    vi.mocked(repo.findByEmail).mockResolvedValue(undefined);
    expect(await svc.checkSelfServe(ask)).toEqual({ selfServe: false });
    vi.mocked(repo.findByEmail).mockResolvedValue({ ...row, billing_owner: null, sf_user_id: null, stripe_status: 'canceled', stripe_renewal_date: null });
    expect(await svc.checkSelfServe(ask)).toEqual({ selfServe: false });
    vi.mocked(repo.findByEmail).mockResolvedValue({ ...row, billing_owner: 'esf', sf_user_id: null, stripe_status: 'active', stripe_renewal_date: T });
    expect(await svc.checkSelfServe(ask)).toEqual({ selfServe: false });
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    expect(await svc.checkSelfServe(ask)).toEqual({ selfServe: false });
  });
  it('rejects a malformed request', async () => {
    await expect(svc.checkSelfServe({ sfUserId: 'x' })).rejects.toMatchObject({ status: 400 });
  });
});

describe('billing state', () => {
  it('applies a newer state to the user and the tenant subscription', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    const r = await svc.applyBillingState({ data: { sfUserId: 'esf-u1', billing: billing({ seq: 50, paymentStatus: 'canceling', stripeStatus: 'active', cancelAtPeriodEnd: true }) } });
    expect(r).toEqual({ applied: true });
    expect(repo.applyBilling).toHaveBeenCalledWith(501, 50, expect.objectContaining({ stripeStatus: 'canceling', cardOnFile: true }));
    expect(subscriptionRepository.upsertSubscription).toHaveBeenCalledWith('esf_db_abc_ada', expect.objectContaining({ status: 'active', cancel_at_period_end: true }));
  });

  it('ignores an older message and touches nothing else', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    vi.mocked(repo.applyBilling).mockResolvedValue(false);
    expect(await svc.applyBillingState({ data: { sfUserId: 'esf-u1', billing: billing({ seq: 3 }) } })).toEqual({ applied: false });
    expect(subscriptionRepository.upsertSubscription).not.toHaveBeenCalled();
  });

  it('answers 425 (try again) while the account push has not arrived', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue(undefined);
    await expect(svc.applyBillingState({ data: { sfUserId: 'esf-u1', billing: billing() } })).rejects.toMatchObject({ status: 425 });
  });
});
