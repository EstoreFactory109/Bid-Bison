/**
 * Two SP-API client sets: rows made before the switch keep the original client (old); new connections and
 * reconnects use the new client once LWA_NEW_CLIENT_ID / _SECRET are set; each row stores the client its token needs.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

const repo = {
  getAppConfig: vi.fn(),
  findCredentialByTypeAndMarketplace: vi.fn(),
  updateCredentialById: vi.fn(),
  insertCredential: vi.fn(),
  findTimezone: vi.fn(),
  insertTimezone: vi.fn(),
  listCredentials: vi.fn(),
  hasActiveAdvertisingMarketplace: vi.fn(),
  findCredentialByProfileIdAny: vi.fn(),
};
const userRepository = { findById: vi.fn() };
vi.mock('../../repositories/user-setting.repository.js', () => ({ userSettingRepository: repo }));
vi.mock('../../repositories/user.repository.js', () => ({ userRepository }));
vi.mock('../../repositories/tenant-lookup.repository.js', () => ({ requireTenantDbName: vi.fn(async () => 'esf_db_test') }));
vi.mock('../../utils/amazon-oauth.js', () => ({
  exchangeCodeForTokens: vi.fn(async () => ({ access_token: 'new-a', refresh_token: 'new-r' })),
  listAdvertisingProfiles: vi.fn(),
  getAdvertisingRegion: vi.fn(() => 'na'),
}));
vi.mock('../../services/event-seeder.service.js', () => ({ eventSeederService: { seedDefaultConfigs: vi.fn(async () => undefined) } }));
vi.mock('../../services/scheduler.service.js', () => ({ schedulerService: { registerForUser: vi.fn(async () => undefined) } }));
vi.mock('../../services/mail.service.js', () => ({ sendAccountConnectedNotification: vi.fn(async () => undefined) }));
vi.mock('../../services/conversion-tracking.service.js', () => ({ conversionTrackingService: {} }));
vi.mock('../../queues/email-sequence.queue.js', () => ({ emailSequenceQueue: { add: vi.fn() } }));
vi.mock('../../services/lifecycle-event.service.js', () => ({ lifecycleEventService: { emit: vi.fn() } }));
vi.mock('../../services/ams-subscription.service.js', () => ({ amsSubscriptionService: { ensureForProfile: vi.fn() } }));
vi.mock('../../services/sales-snapshot.service.js', () => ({ salesSnapshotService: { syncBrandNames: vi.fn() } }));
vi.mock('../../utils/cache.util.js', () => ({ invalidateAdminUsersList: vi.fn() }));

const { userSettingService, resolveAppConfig, sellerQiOldConfigured, spSetForNewConnections, writeSpCredential } = await import('../../services/user-setting.service.js');
const { exchangeCodeForTokens } = await import('../../utils/amazon-oauth.js');


const US = 'ATVPDKIKX0DER';
const ENV = ['LWA_CLIENT_ID', 'LWA_CLIENT_SECRET', 'LWA_APPLICATION_ID', 'LWA_NEW_CLIENT_ID', 'LWA_NEW_CLIENT_SECRET', 'LWA_NEW_APPLICATION_ID', 'SELLERQI_OLD_LWA_CLIENT_ID', 'SELLERQI_OLD_LWA_CLIENT_SECRET'] as const;
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
const setNew = (on: boolean) => {
  process.env['LWA_CLIENT_ID'] = 'old-id'; process.env['LWA_CLIENT_SECRET'] = 'old-secret'; process.env['LWA_APPLICATION_ID'] = 'amzn1.sp.solution.app';
  if (on) { process.env['LWA_NEW_CLIENT_ID'] = 'new-id'; process.env['LWA_NEW_CLIENT_SECRET'] = 'new-secret'; }
  else { delete process.env['LWA_NEW_CLIENT_ID']; delete process.env['LWA_NEW_CLIENT_SECRET']; }
  delete process.env['LWA_NEW_APPLICATION_ID'];
};
const storedClient = (call: unknown[]) => JSON.parse(String((call[2] as Record<string, unknown>)['credential_details']))['client_id'];

beforeEach(() => {
  vi.clearAllMocks();
  repo.getAppConfig.mockResolvedValue({});
  repo.findTimezone.mockResolvedValue({ id: 1 });
  repo.listCredentials.mockResolvedValue([]);
  repo.findCredentialByTypeAndMarketplace.mockResolvedValue(null);
});
afterAll(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe('SP-API credential sets', () => {
  it('without the new keys everything stays on the original client', () => {
    setNew(false);
    expect(spSetForNewConnections()).toBe('old');
    expect(resolveAppConfig({}, 'new').lwa_client_id).toBe('old-id');
  });

  it('with the new keys the new set has its own client and keeps the application id', () => {
    setNew(true);
    expect(spSetForNewConnections()).toBe('new');
    const cfg = resolveAppConfig({}, 'new');
    expect([cfg.lwa_client_id, cfg.lwa_client_secret, cfg.lwa_application_id]).toEqual(['new-id', 'new-secret', 'amzn1.sp.solution.app']);
    expect(resolveAppConfig({}).lwa_client_id).toBe('old-id');
    process.env['LWA_NEW_APPLICATION_ID'] = 'amzn1.sp.solution.other';
    expect(resolveAppConfig({}, 'new').lwa_application_id).toBe('amzn1.sp.solution.other');
  });

  it('a connect or reconnect exchanges the code with the new client and stores it on the row', async () => {
    setNew(true);
    await userSettingService.generateRefreshToken('192', { spapi_oauth_code: 'code', selling_partner_id: 'A1', seller_name: 'S', marketplace_id: US });
    expect(vi.mocked(exchangeCodeForTokens).mock.calls[0]?.slice(2)).toEqual(['new-id', 'new-secret']);
    expect(JSON.parse(String(repo.insertCredential.mock.calls[0]?.[1]['credential_details']))['client_id']).toBe('new-id');
  });

  it('a token pushed from SellerQI updates an existing row with the client of its own set', async () => {
    setNew(true);
    repo.findCredentialByTypeAndMarketplace.mockResolvedValue({ id: 41, credential_details: JSON.stringify({ refresh_token: 'r0', client_id: 'old-id' }) });
    await writeSpCredential('192', 'esf_db_test', { accessToken: 'a', refreshToken: 'r-new', marketplaceId: US, sellerName: null, sellingPartnerId: 'A1', isPrimary: true, credentials: 'new' });
    expect(storedClient(repo.updateCredentialById.mock.calls[0]!)).toBe('new-id');
    vi.clearAllMocks();
    repo.getAppConfig.mockResolvedValue({});
    repo.findCredentialByTypeAndMarketplace.mockResolvedValue({ id: 41, credential_details: JSON.stringify({ refresh_token: 'r0', client_id: 'old-id' }) });
    await writeSpCredential('192', 'esf_db_test', { accessToken: 'a', refreshToken: 'r-old', marketplaceId: US, sellerName: null, sellingPartnerId: 'A1', isPrimary: true });
    expect(storedClient(repo.updateCredentialById.mock.calls[0]!)).toBe('old-id');
  });

  it("SellerQI's original client is its own set, separate from Bid Bison's old client", async () => {
    setNew(true);
    delete process.env['SELLERQI_OLD_LWA_CLIENT_ID']; delete process.env['SELLERQI_OLD_LWA_CLIENT_SECRET'];
    expect(sellerQiOldConfigured()).toBe(false);
    process.env['SELLERQI_OLD_LWA_CLIENT_ID'] = 'sqi-old-id'; process.env['SELLERQI_OLD_LWA_CLIENT_SECRET'] = 'sqi-old-secret';
    expect(sellerQiOldConfigured()).toBe(true);
    const cfg = resolveAppConfig({}, 'sellerqi-old');
    expect([cfg.lwa_client_id, cfg.lwa_client_secret, cfg.lwa_application_id]).toEqual(['sqi-old-id', 'sqi-old-secret', 'amzn1.sp.solution.app']);
    expect(resolveAppConfig({}).lwa_client_id).toBe('old-id');
    expect(resolveAppConfig({}, 'new').lwa_client_id).toBe('new-id');
    await writeSpCredential('192', 'esf_db_test', { accessToken: 'a', refreshToken: 'r-sqi', marketplaceId: US, sellerName: null, sellingPartnerId: 'A1', isPrimary: true, credentials: 'sellerqi-old' });
    expect(JSON.parse(String(repo.insertCredential.mock.calls[0]?.[1]['credential_details']))['client_id']).toBe('sqi-old-id');
  });

  it('the consent link uses the new set (the client builds it from lwa_application_id)', async () => {
    setNew(true);
    userRepository.findById.mockResolvedValue({ db_name: 'esf_db_test' });
    process.env['LWA_NEW_APPLICATION_ID'] = 'amzn1.sp.solution.other';
    const { app_config } = await userSettingService.getUserCredentials('192');
    expect([app_config.lwa_application_id, app_config.lwa_client_id]).toEqual(['amzn1.sp.solution.other', 'new-id']);
  });
});
