/** Only accounts billed by eStore Factory are held on "loading"; the internal route answers eStore Factory. */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/esf-account.repository.js', () => ({ esfAccountRepository: { findBySfUserId: vi.fn() } }));
vi.mock('../../services/first-analysis-email.service.js', () => ({ getFetchState: vi.fn() }));

const { esfAccountRepository } = await import('../../repositories/esf-account.repository.js');
const { getFetchState } = await import('../../services/first-analysis-email.service.js');
const { firstFetchStatusService: svc } = await import('../../services/first-fetch-status.service.js');
const { internalController } = await import('../../controllers/internal.controller.js');

const row = { id: 678, name: 'A', email: 'a@x', db_name: 'esf_db_x', billing_owner: 'esf' };
const fakeRes = () => {
  const res: { code: number; body: unknown; status: (c: number) => typeof res; json: (b: unknown) => typeof res } = {
    code: 200, body: null,
    status(c) { res.code = c; return res; },
    json(b) { res.body = b; return res; },
  };
  return res;
};

beforeEach(() => vi.clearAllMocks());

describe('first fetch status', () => {
  it('holds an eStore Factory account until its data is in', async () => {
    vi.mocked(getFetchState).mockResolvedValue({ inflight: 100, terminal: 10, oldestReportAgeSec: 600, coreData: 1, coreFailed: 0 });
    expect(await svc.forUser(row)).toEqual({ state: 'loading', done: 10, total: 110 });
  });

  it('never holds an account Bid Bison bills itself', async () => {
    expect((await svc.forUser({ ...row, billing_owner: null })).state).toBe('ready');
    expect(getFetchState).not.toHaveBeenCalled();
  });

  it('is loading while the account has no database yet', async () => {
    expect((await svc.forUser({ ...row, db_name: null })).state).toBe('loading');
  });

  it('the internal route answers the state, 404 for an unknown person, 400 without an id', async () => {
    vi.mocked(esfAccountRepository.findBySfUserId).mockResolvedValueOnce(row);
    vi.mocked(getFetchState).mockResolvedValueOnce({ inflight: 0, terminal: 50, oldestReportAgeSec: 600, coreData: 3, coreFailed: 0 });
    const ok = fakeRes();
    await internalController.dataStatus({ body: { sfUserId: 'sf-1' } } as never, ok as never);
    expect(ok.body).toEqual({ data: { state: 'ready', done: 50, total: 50 } });

    vi.mocked(esfAccountRepository.findBySfUserId).mockResolvedValueOnce(undefined);
    const missing = fakeRes();
    await internalController.dataStatus({ body: { sfUserId: 'sf-2' } } as never, missing as never);
    expect(missing.code).toBe(404);

    const bad = fakeRes();
    await internalController.dataStatus({ body: {} } as never, bad as never);
    expect(bad.code).toBe(400);
  });
});
