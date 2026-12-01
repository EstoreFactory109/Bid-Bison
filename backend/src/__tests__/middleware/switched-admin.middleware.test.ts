/**
 * B Mate is reachable only by an admin inside a seller's account ("Login as user").
 * A seller logging in normally, or an impersonation by a non-admin, is refused.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/user.repository.js', () => ({ userRepository: { findById: vi.fn() } }));
const { userRepository } = await import('../../repositories/user.repository.js');
const { switchedAdminMiddleware } = await import('../../middleware/switched-admin.middleware.js');

function run(req: Record<string, unknown>) {
  const res = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json: vi.fn() };
  const next = vi.fn();
  return switchedAdminMiddleware(req as never, res as never, next).then(() => ({ res, next }));
}

describe('switchedAdminMiddleware', () => {
  beforeEach(() => vi.mocked(userRepository.findById).mockReset());

  it('refuses a normal seller login', async () => {
    const { res, next } = await run({ impersonated: false, user: { id: '593' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('lets an admin inside "Login as user" through', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ id: 1, user_type: 1 } as never);
    const { next } = await run({ impersonated: true, impersonatorId: '1', user: { id: '593' } });
    expect(next).toHaveBeenCalled();
  });

  it('refuses when the impersonator is not an admin', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ id: 7, user_type: 2 } as never);
    const { res, next } = await run({ impersonated: true, impersonatorId: '7', user: { id: '593' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('lets an account manager in an assigned account through', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ id: 9, user_type: 5 } as never);
    const { next } = await run({
      impersonated: true, impersonatorId: '9', impersonatorRole: 'account_manager',
      accountManagerAccessChecked: true, user: { id: '593' },
    });
    expect(next).toHaveBeenCalled();
  });

  it('refuses an account manager whose access was not confirmed', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ id: 9, user_type: 5 } as never);
    const { res, next } = await run({
      impersonated: true, impersonatorId: '9', impersonatorRole: 'account_manager', user: { id: '593' },
    });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('refuses an admin-role token whose impersonator is an account manager', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ id: 9, user_type: 5 } as never);
    const { res, next } = await run({ impersonated: true, impersonatorId: '9', impersonatorRole: 'admin', user: { id: '593' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });
});

describe('bmateAccessMiddleware', () => {
  beforeEach(() => vi.mocked(userRepository.findById).mockReset());

  async function runAccess(req: Record<string, unknown>) {
    vi.resetModules();
    vi.doMock('../../middleware/agency-status.middleware.js', () => ({
      agencyStatusMiddleware: vi.fn(async (_q: unknown, _r: unknown, n: () => unknown) => { await n(); }),
    }));
    vi.doMock('../../middleware/subscription-status.middleware.js', () => ({
      subscriptionStatusMiddleware: vi.fn(async (_q: unknown, r: { status(c: number): { json(b: unknown): void } }, n: () => unknown) => {
        if (req['locked']) { r.status(403).json({ code: 'SUBSCRIPTION_REQUIRED' }); return; }
        await n();
      }),
    }));
    vi.doMock('../../repositories/user.repository.js', () => ({ userRepository }));
    const { bmateAccessMiddleware } = await import('../../middleware/switched-admin.middleware.js');
    const res = { statusCode: 200, status(c: number) { this.statusCode = c; return this; }, json: vi.fn() };
    const next = vi.fn();
    await bmateAccessMiddleware(req as never, res as never, next);
    return { res, next };
  }

  it('lets a seller in their own account through the data-page gates', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ id: 593, user_type: 3 } as never);
    const { next } = await runAccess({ impersonated: false, user: { id: '593' } });
    expect(next).toHaveBeenCalled();
  });

  it('refuses a seller whose subscription is locked', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ id: 593, user_type: 3 } as never);
    const { res, next } = await runAccess({ impersonated: false, locked: true, user: { id: '593' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('refuses an agency login', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ id: 7, user_type: 2 } as never);
    const { res, next } = await runAccess({ impersonated: false, user: { id: '7' } });
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });
});
