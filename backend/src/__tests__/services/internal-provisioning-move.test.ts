/**
 * The move of Bid Bison customers to eStore Factory's one sign-in: the export lists who moves (with the password
 * hash, so they keep their password), and the link sets only sf_user_id, never billing.
 */import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/esf-account.repository.js', () => ({
  esfAccountRepository: { findBySfUserId: vi.fn(), findByEmail: vi.fn(), link: vi.fn(), linkOnly: vi.fn(), listForMove: vi.fn(), create: vi.fn(), applyBilling: vi.fn() },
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
const { internalProvisioningService: svc, InternalRequestError } = await import('../../services/internal-provisioning.service.js');

const row = (over: Record<string, unknown> = {}) => ({
  id: 10, email: ' Ada@Example.com ', name: 'Ada Lovelace', first_name: 'Ada', last_name: 'Lovelace', country_code: 'US',
  password: '$2b$10$hash', user_type: 3, sf_user_id: null, billing_owner: null, stripe_status: 'active', ...over,
});

describe('exportAccounts', () => {
  beforeEach(() => vi.clearAllMocks());

  it('returns each account with its hash, and whether it still pays Bid Bison itself', async () => {
    vi.mocked(repo.listForMove).mockResolvedValue([
      row(),
      row({ id: 11, email: 'b@x.com', billing_owner: 'esf', stripe_status: 'active' }),
      row({ id: 12, email: 'c@x.com', stripe_status: 'canceled', user_type: 2 }),
    ] as never);
    const out = await svc.exportAccounts({ afterId: 0, limit: 3 });
    expect(repo.listForMove).toHaveBeenCalledWith(0, 3);
    expect(out.accounts.map((a) => [a.appUserRef, a.email, a.paysBidBison, a.userType])).toEqual([
      ['10', 'ada@example.com', true, 3], ['11', 'b@x.com', false, 3], ['12', 'c@x.com', false, 2],
    ]);
    expect(out.accounts[0]!.passwordHash).toBe('$2b$10$hash');
    expect(out.nextAfterId).toBe(12);
  });

  it('says there is no next page when the page is not full, and skips rows without a password', async () => {
    vi.mocked(repo.listForMove).mockResolvedValue([row({ password: '' }), row({ id: 13 })] as never);
    const out = await svc.exportAccounts({ afterId: 5 });
    expect(repo.listForMove).toHaveBeenCalledWith(5, 100);
    expect(out.accounts.map((a) => a.appUserRef)).toEqual(['13']);
    expect(out.nextAfterId).toBeNull();
  });

  it('refuses a page over 100', async () => {
    await expect(svc.exportAccounts({ limit: 500 })).rejects.toBeInstanceOf(InternalRequestError);
  });
});

describe('linkAccount', () => {
  beforeEach(() => vi.clearAllMocks());
  const body = { appUserRef: '10', email: 'ada@example.com', sfUserId: 'esf-u1' };

  it('links, and touches nothing else', async () => {
    vi.mocked(repo.linkOnly).mockResolvedValue('linked');
    await expect(svc.linkAccount(body)).resolves.toEqual({ linked: true, already: false });
    expect(repo.linkOnly).toHaveBeenCalledWith(10, 'ada@example.com', 'esf-u1');
    expect(repo.link).not.toHaveBeenCalled();
    expect(repo.applyBilling).not.toHaveBeenCalled();
  });

  it('is safe to run again', async () => {
    vi.mocked(repo.linkOnly).mockResolvedValue('already');
    await expect(svc.linkAccount(body)).resolves.toEqual({ linked: false, already: true });
  });

  it.each([
    ['not_found', 404], ['email_mismatch', 409], ['other_account', 409], ['sf_in_use', 409],
  ] as const)('refuses %s with %i', async (result, status) => {
    vi.mocked(repo.linkOnly).mockResolvedValue(result);
    await expect(svc.linkAccount(body)).rejects.toMatchObject({ status });
  });

  it('refuses a bad body', async () => {
    await expect(svc.linkAccount({ ...body, appUserRef: 'x' })).rejects.toMatchObject({ status: 400 });
  });
});
