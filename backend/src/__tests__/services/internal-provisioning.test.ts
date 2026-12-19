/**
 * The eStore Factory account push: creates (or links) the user, applies the plan, stores SP-API and Ads credentials
 * and starts the first fetch; billing messages are applied only when newer than the last one.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/esf-account.repository.js', () => ({
  esfAccountRepository: { findBySfUserId: vi.fn(), findByEmail: vi.fn(), link: vi.fn(), linkOnly: vi.fn(), listForMove: vi.fn(), create: vi.fn(), applyBilling: vi.fn(), convertDataOnly: vi.fn() },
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
  amazonAppConfig: vi.fn(async (_db?: string, set = 'old') => ({
    lwa_client_id: set === 'new' ? 'lwa-new-id' : set === 'sellerqi-old' ? 'sqi-old-id' : 'lwa-id',
    lwa_client_secret: set === 'new' ? 'lwa-new-secret' : set === 'sellerqi-old' ? 'sqi-old-secret' : 'lwa-secret',
    advertising_client_id: 'ads-id', advertising_client_secret: 'ads-secret', advertising_return_url: 'https://x/callbackads',
  })),
  spSetForNewConnections: vi.fn(() => 'new'),
  sellerQiOldConfigured: vi.fn(() => true),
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
const { lwaRefresh } = await import('../../utils/lwa-refresh.util.js');
const { listAdvertisingProfiles } = await import('../../utils/amazon-oauth.js');
const oauth = await import('../../utils/amazon-oauth.js');
const { internalProvisioningService: svc, InternalRequestError, profileDetails, profileAccountInfo } = await import('../../services/internal-provisioning.service.js');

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

describe('data-only push (central fetch)', () => {
  const dataOnly = (over: Record<string, unknown> = {}) => {
    const p = push({ dataOnly: true, ...over }) as { data: Record<string, unknown> };
    delete p.data['billing'];
    return p;
  };

  it('creates a data-only row, stores the Ads connection, sends no plan and no notice', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValueOnce(undefined).mockResolvedValue({ ...row, data_only: 1 });
    vi.mocked(repo.findByEmail).mockResolvedValue(undefined);
    vi.mocked(repo.create).mockResolvedValue({ ...row, db_name: null, data_only: 1 });
    const result = await svc.provisionAccount(dataOnly());
    expect(repo.create).toHaveBeenCalledWith(expect.objectContaining({ sfUserId: 'esf-u1', dataOnly: true }));
    expect(repo.applyBilling).not.toHaveBeenCalled();
    expect(settings.writeAdsCredential).toHaveBeenCalled();
    expect(settings.notifyAccountConnected).not.toHaveBeenCalled();
    expect(schedulerService.registerForUser).toHaveBeenCalledWith('501', 'esf_db_abc_ada');
    expect(result).toMatchObject({ appUserRef: '501', dataOnly: true });
  });

  it('makes no database while there are no Ads to fetch', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue(undefined);
    vi.mocked(repo.findByEmail).mockResolvedValue(undefined);
    vi.mocked(repo.create).mockResolvedValue({ ...row, db_name: null, data_only: 1 });
    const p = dataOnly(); (p.data['amazon'] as { ads: unknown[] }).ads = [];
    const result = await svc.provisionAccount(p);
    expect(dbProvisionerService.provisionUserDb).not.toHaveBeenCalled();
    expect(result).toEqual({ appUserRef: '501', connected: [], skipped: [], dataOnly: true });
  });

  it('never takes over an existing account found by email: refused, nothing linked or created', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue(undefined);
    vi.mocked(repo.findByEmail).mockResolvedValue({ ...row, sf_user_id: null, stripe_status: 'canceled', stripe_renewal_date: null, data_only: 0 });
    await expect(svc.provisionAccount(dataOnly())).rejects.toMatchObject({ status: 409 });
    expect(repo.create).not.toHaveBeenCalled();
    expect(repo.link).not.toHaveBeenCalled();
  });

  it('a real push (with billing) turns a data-only account into the person\'s own', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row, data_only: 1 });
    vi.mocked(repo.convertDataOnly).mockResolvedValue(true);
    const result = await svc.provisionAccount(push());
    expect(repo.convertDataOnly).toHaveBeenCalledWith(501);
    expect(repo.applyBilling).toHaveBeenCalled();
    expect(settings.notifyAccountConnected).toHaveBeenCalled();
    expect(result).toMatchObject({ activated: true });
  });

  it('a push without billing that is not data-only is refused', async () => {
    const p = push() as { data: Record<string, unknown> }; delete p.data['billing'];
    await expect(svc.provisionAccount(p)).rejects.toMatchObject({ status: 400 });
  });

  it('billing state for a data-only account is ignored', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row, data_only: 1 });
    const state = { data: { sfUserId: 'esf-u1', billing: (push() as { data: { billing: unknown } }).data.billing } };
    expect(await svc.applyBillingState(state)).toEqual({ applied: false });
    expect(repo.applyBilling).not.toHaveBeenCalled();
  });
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
  it('a customer moved to the eStore Factory sign-in who still pays Bid Bison directly is self-serve (their own row)', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row, email: 'old@example.com' });
    vi.mocked(repo.findByEmail).mockResolvedValue({ ...row, billing_owner: null, sf_user_id: 'esf-u1', stripe_status: 'active', stripe_renewal_date: T });
    expect(await svc.checkSelfServe(ask)).toEqual({ selfServe: true, status: 'active', renewalDate: T });
    expect(repo.findByEmail).toHaveBeenLastCalledWith('old@example.com');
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


describe('SP-API credential sets', () => {
  const withSets = () => push({
    amazon: {
      spApi: [
        { country: 'US', marketplaceId: 'ATVPDKIKX0DER', isPrimary: true, sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|old-token-1', credentials: 'old' },
        { country: 'UK', marketplaceId: 'A1F83G8C2ARO7P', isPrimary: false, sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|new-token-1', credentials: 'new' },
        { country: 'CA', marketplaceId: 'A2EUQ1WTGCTBG2', isPrimary: false, sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|unmarked-1' },
      ],
      ads: [],
    },
  });

  it("refreshes an old token with SellerQI's original client (not Bid Bison's) and a new one with the new client (missing = old)", async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    await svc.provisionAccount(withSets());
    const calls = vi.mocked(lwaRefresh).mock.calls.map((c) => JSON.stringify(c));
    expect(calls.find((c) => c.includes('old-token'))).toContain('sqi-old-id');
    expect(calls.find((c) => c.includes('new-token'))).toContain('lwa-new-id');
    expect(calls.find((c) => c.includes('unmarked'))).toContain('sqi-old-id');
    expect(calls.some((c) => c.includes('"lwa-id"'))).toBe(false);
    const sets = vi.mocked(settings.writeSpCredential).mock.calls.map((c) => [c[2].marketplaceId, c[2].credentials]);
    expect(sets).toEqual(expect.arrayContaining([['ATVPDKIKX0DER', 'sellerqi-old'], ['A1F83G8C2ARO7P', 'new'], ['A2EUQ1WTGCTBG2', 'sellerqi-old']]));
  });

  it("refuses the whole push, writing nothing, when an old token arrives and SellerQI's original client is not configured", async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    vi.mocked(settings.sellerQiOldConfigured).mockReturnValueOnce(false);
    await expect(svc.provisionAccount(withSets())).rejects.toMatchObject({ status: 503 });
    expect(settings.writeSpCredential).not.toHaveBeenCalled();
  });

  it("stores a moved customer's own Bid Bison token with Bid Bison's own client", async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    await svc.provisionAccount(push({
      amazon: { spApi: [{ country: 'US', marketplaceId: 'ATVPDKIKX0DER', isPrimary: true, sellingPartnerId: 'A1SELLER', refreshToken: 'Atzr|bb-token-1', credentials: 'bidbison' }], ads: [] },
    }));
    expect(JSON.stringify(vi.mocked(lwaRefresh).mock.calls[0])).toContain('"lwa-id"');
    expect(vi.mocked(settings.writeSpCredential).mock.calls[0]![2].credentials).toBe('old');
  });

  it('refuses a new-set token when the new credentials are not configured here', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    vi.mocked(settings.spSetForNewConnections).mockReturnValueOnce('old');
    await expect(svc.provisionAccount(withSets())).rejects.toBeInstanceOf(InternalRequestError);
  });
});

describe('pushed connections without full details (accounts SellerQI connected before it kept them)', () => {
  const bare = () => push({
    amazon: {
      spApi: [{ country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', isPrimary: true, sellingPartnerId: null, refreshToken: 'Atzr|sp-token-1' }],
      ads: [{
        country: 'US', region: 'NA', marketplaceId: 'ATVPDKIKX0DER', profileId: '111', countryCode: null, currencyCode: null, timezone: null,
        accountInfoId: null, accountName: null, accountType: null, refreshToken: 'Atzr|ads-token-1',
      }],
    },
  });
  const amazonProfiles = [
    { profileId: 999, countryCode: 'CA', currencyCode: 'CAD', timezone: 'America/Toronto', accountInfo: { id: 'A1OTHER', type: 'seller', name: 'Other' } },
    { profileId: 111, countryCode: 'US', currencyCode: 'USD', timezone: 'America/Los_Angeles', accountInfo: { id: 'A1SELLER', type: 'seller', name: 'My Brand' } },
  ];

  it('reads the Ads profile from Amazon and gives the Seller Central row its seller id and name', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    vi.mocked(listAdvertisingProfiles).mockResolvedValueOnce(amazonProfiles);

    await svc.provisionAccount(bare());

    expect(listAdvertisingProfiles).toHaveBeenCalledWith('Atza|fresh', 'ads-id', 'na');
    const ads = JSON.parse(vi.mocked(settings.writeAdsCredential).mock.calls[0]![2].credentialDetails);
    expect(ads).toMatchObject({ seller_id: 'A1SELLER', currency_code: 'USD', time_zone: 'America/Los_Angeles', seller_name: 'My Brand' });
    expect(vi.mocked(settings.writeSpCredential).mock.calls[0]![2]).toMatchObject({ sellingPartnerId: 'A1SELLER', sellerName: 'My Brand' });
  });

  it('still saves both connections when Amazon\'s profile list cannot be read', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    vi.mocked(listAdvertisingProfiles).mockRejectedValueOnce(new Error('Amazon 500'));

    const result = await svc.provisionAccount(bare());

    expect(result.connected).toEqual(['ATVPDKIKX0DER']);
    expect(settings.writeAdsCredential).toHaveBeenCalledTimes(1);
    expect(vi.mocked(settings.writeSpCredential).mock.calls[0]![2]).toMatchObject({ sellingPartnerId: null });
  });

  it('does not call Amazon when every detail was sent', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ ...row });
    await svc.provisionAccount(push());
    expect(listAdvertisingProfiles).not.toHaveBeenCalled();
  });

  it('profileDetails picks the profile by id and ignores junk', () => {
    expect(profileDetails(amazonProfiles, '111')).toEqual({
      accountInfoId: 'A1SELLER', accountName: 'My Brand', accountType: 'seller', currencyCode: 'USD', timezone: 'America/Los_Angeles', countryCode: 'US',
    });
    expect(profileDetails(amazonProfiles, '222')).toBeNull();
    expect(profileDetails(null as unknown as unknown[], '111')).toBeNull();
  });
});

describe('connected emails on a repeated push', () => {
  it('only marketplaces this push connected first, all on activation, none when unreadable', async () => {
    const { connectedEmailMarkets } = await import('../../services/internal-provisioning.service.js');
    expect(connectedEmailMarkets(['US', 'CA', 'US'], new Set(['US']), false)).toEqual(['CA']);
    expect(connectedEmailMarkets(['US'], new Set(['US']), false)).toEqual([]);
    expect(connectedEmailMarkets(['US', 'CA'], new Set(['US']), true)).toEqual(['US', 'CA']);
    expect(connectedEmailMarkets(['US'], null, false)).toEqual([]);
  });
});
