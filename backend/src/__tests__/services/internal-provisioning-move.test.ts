/**
 * The move of Bid Bison customers to eStore Factory's one sign-in: the export lists who moves (with the password
 * hash, so they keep their password), and the link sets only sf_user_id, never billing.
 */import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/esf-account.repository.js', () => ({
  esfAccountRepository: { findBySfUserId: vi.fn(), findByEmail: vi.fn(), link: vi.fn(), linkOnly: vi.fn(), listForMove: vi.fn(), create: vi.fn(), applyBilling: vi.fn(), closeDataOnly: vi.fn(), setServed: vi.fn() },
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

const tenantQuery = vi.fn();
vi.mock('../../lib/tenant-db.js', async (orig) => ({
  ...(await orig<typeof import('../../lib/tenant-db.js')>()),
  getTenantPool: vi.fn(() => ({ query: tenantQuery })),
}));

const { esfAccountRepository: repo } = await import('../../repositories/esf-account.repository.js');
const { internalProvisioningService: svc, InternalRequestError, connectionsOf, spMarkerOf } = await import('../../services/internal-provisioning.service.js');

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

describe('exportConnections (a moved customer\'s Amazon connections)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env['LWA_NEW_CLIENT_ID'] = 'lwa-new-id';
    process.env['SELLERQI_OLD_LWA_CLIENT_ID'] = 'sqi-old-id';
  });

  const sp = (over: Record<string, unknown> = {}, details: Record<string, unknown> = {}) => ({
    credential_type: 'SP-API', marketplace_id: 'ATVPDKIKX0DER', profile_id: 'A1SELLER', status: 1, is_cogs_consider: 1,
    reconnect_required_at: null, deleted_at: null,
    credential_details: JSON.stringify({ refresh_token: 'Atzr|sp', client_id: 'lwa-id', selling_partner_id: 'A1SELLER', seller_name: 'Ada Co', ...details }),
    ...over,
  });
  const ads = (over: Record<string, unknown> = {}, details: Record<string, unknown> = {}) => ({
    credential_type: 'Advertising-API', marketplace_id: 'ATVPDKIKX0DER', profile_id: '111', status: 1, is_cogs_consider: 0,
    reconnect_required_at: null, deleted_at: null,
    credential_details: JSON.stringify({ refresh_token: 'Atzr|ads', seller_id: 'ENTITY1', seller_name: 'Ada Co', seller_type: 'seller', country_code: 'US', currency_code: 'USD', time_zone: 'America/Los_Angeles', ...details }),
    ...over,
  });

  it('names which client made each Seller Central token', () => {
    expect(spMarkerOf('lwa-new-id')).toBe('new');
    expect(spMarkerOf('sqi-old-id')).toBe('old');
    expect(spMarkerOf('lwa-id')).toBe('bidbison');
    expect(spMarkerOf('')).toBe('bidbison');
  });

  it('returns live Seller Central and Advertising connections in SellerQI\'s shape', () => {
    const out = connectionsOf([
      sp(), sp({ marketplace_id: 'A2EUQ1WTGCTBG2', is_cogs_consider: 0, reconnect_required_at: 123 }, { client_id: 'lwa-new-id' }),
      ads(), sp({ status: 0 }), ads({ deleted_at: 5 }), sp({}, { refresh_token: '' }), { ...sp(), credential_details: 'not json' },
    ] as never);
    expect(out.spApi).toEqual([
      { marketplaceId: 'ATVPDKIKX0DER', countryCode: 'US', sellingPartnerId: 'A1SELLER', sellerName: 'Ada Co', refreshToken: 'Atzr|sp', credentials: 'bidbison', isPrimary: true, needsReconnect: false },
      { marketplaceId: 'A2EUQ1WTGCTBG2', countryCode: 'CA', sellingPartnerId: 'A1SELLER', sellerName: 'Ada Co', refreshToken: 'Atzr|sp', credentials: 'new', isPrimary: false, needsReconnect: true },
    ]);
    expect(out.ads).toEqual([{
      marketplaceId: 'ATVPDKIKX0DER', countryCode: 'US', profileId: '111', currencyCode: 'USD', timezone: 'America/Los_Angeles',
      accountInfoId: 'ENTITY1', accountName: 'Ada Co', accountType: 'seller', refreshToken: 'Atzr|ads', needsReconnect: false,
    }]);
  });

  it('answers only for the account linked to that person', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ id: 10, db_name: 'esf_db_abc_ada' } as never);
    tenantQuery.mockResolvedValue([[sp(), ads()]]);
    const out = await svc.exportConnections({ appUserRef: '10', sfUserId: 'sf-1' });
    expect(out.spApi).toHaveLength(1);
    expect(out.ads).toHaveLength(1);

    await expect(svc.exportConnections({ appUserRef: '11', sfUserId: 'sf-1' })).rejects.toMatchObject({ status: 404 });
    vi.mocked(repo.findBySfUserId).mockResolvedValue(undefined);
    await expect(svc.exportConnections({ appUserRef: '10', sfUserId: 'sf-1' })).rejects.toBeInstanceOf(InternalRequestError);
    await expect(svc.exportConnections({ appUserRef: 'x', sfUserId: 'sf-1' })).rejects.toMatchObject({ status: 400 });
  });

  it('a tenant that cannot be read fails instead of looking empty', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ id: 10, db_name: 'esf_db_abc_ada' } as never);
    tenantQuery.mockRejectedValue(new Error('connection lost'));
    await expect(svc.exportConnections({ appUserRef: '10', sfUserId: 'sf-1' })).rejects.toThrow('connection lost');
  });

  it('no tenant DB = no connections', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ id: 10, db_name: null } as never);
    expect(await svc.exportConnections({ appUserRef: '10', sfUserId: 'sf-1' })).toEqual({ spApi: [], ads: [] });
  });
});

describe('closeAccount', () => {
  beforeEach(() => vi.clearAllMocks());

  it('closes a data-only account eStore Factory deleted, from the outbox wrapper or a bare body', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ id: 20, data_only: 1 } as never);
    vi.mocked(repo.closeDataOnly).mockResolvedValue(true);
    await expect(svc.closeAccount({ id: 'm1', type: 'account.closed', data: { sfUserId: 'esf-u1' } })).resolves.toEqual({ closed: true });
    expect(repo.findBySfUserId).toHaveBeenCalledWith('esf-u1');
    expect(repo.closeDataOnly).toHaveBeenCalledWith(20);
    await expect(svc.closeAccount({ sfUserId: 'esf-u1' })).resolves.toEqual({ closed: true });
  });

  it('leaves a customer\'s own account alone and answers for an unknown person', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValueOnce({ id: 21, data_only: 0 } as never);
    await expect(svc.closeAccount({ sfUserId: 'esf-u2' })).resolves.toEqual({ closed: false, reason: 'customer' });
    vi.mocked(repo.findBySfUserId).mockResolvedValueOnce(undefined);
    await expect(svc.closeAccount({ sfUserId: 'esf-u3' })).resolves.toEqual({ closed: false, reason: 'unknown' });
    expect(repo.closeDataOnly).not.toHaveBeenCalled();
  });

  it('refuses a body without a person', async () => {
    await expect(svc.closeAccount({})).rejects.toBeInstanceOf(InternalRequestError);
  });
});

const { eventSeederService } = await import('../../services/event-seeder.service.js');

describe('setServed (eStore Factory starts or stops serving a linked account)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('sets the mark and re-checks the fetch state, from the outbox wrapper or a bare body', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ id: 30 } as never);
    vi.mocked(repo.setServed).mockResolvedValue(true);
    await expect(svc.setServed({ id: 'm1', type: 'account.served', data: { sfUserId: 'esf-u1', served: true } }))
      .resolves.toEqual({ applied: true, changed: true });
    expect(repo.setServed).toHaveBeenCalledWith(30, true);
    expect(eventSeederService.reconcileFetchState).toHaveBeenCalledWith('30');
    await expect(svc.setServed({ sfUserId: 'esf-u1', served: false })).resolves.toEqual({ applied: true, changed: true });
    expect(repo.setServed).toHaveBeenLastCalledWith(30, false);
  });

  it('answers for an unknown person without error (the outbox does not retry it)', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue(undefined);
    await expect(svc.setServed({ sfUserId: 'esf-u9', served: true })).resolves.toEqual({ applied: false, reason: 'unknown' });
    expect(repo.setServed).not.toHaveBeenCalled();
    expect(eventSeederService.reconcileFetchState).not.toHaveBeenCalled();
  });

  it('a failed fetch-state check never fails the answer', async () => {
    vi.mocked(repo.findBySfUserId).mockResolvedValue({ id: 31 } as never);
    vi.mocked(repo.setServed).mockResolvedValue(false);
    vi.mocked(eventSeederService.reconcileFetchState).mockRejectedValueOnce(new Error('db down'));
    await expect(svc.setServed({ sfUserId: 'esf-u2', served: true })).resolves.toEqual({ applied: true, changed: false });
  });

  it('refuses a body without a person or a served flag', async () => {
    await expect(svc.setServed({ sfUserId: 'esf-u1' })).rejects.toBeInstanceOf(InternalRequestError);
    await expect(svc.setServed({ served: true })).rejects.toBeInstanceOf(InternalRequestError);
  });
});
