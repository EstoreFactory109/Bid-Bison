/**
 * An account manager's "inside the account" token must stop working as soon as the
 * admin removes the account or disables the manager (authMiddleware asks the service),
 * and must never reach the account owner's settings or billing.
 */
import jwt from 'jsonwebtoken';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/account-manager.service.js', () => ({
  accountManagerService: { canAccess: vi.fn() },
}));
const { accountManagerService } = await import('../../services/account-manager.service.js');
const { authMiddleware } = await import('../../middleware/auth.middleware.js');
const { blockAccountManagerMiddleware } = await import('../../middleware/account-manager.middleware.js');
const { jwtConfig } = await import('../../config/jwt.config.js');
const { generateUserToken } = await import('../../utils/auth-token.js');
const { mockNext, mockRequest, mockResponse } = await import('../helpers/express.js');

const managerToken = () =>
  generateUserToken({ id: 593, email: 'seller@example.com' }, { impersonatedBy: 9, impRole: 'account_manager' });

describe('authMiddleware with an account manager token', () => {
  beforeEach(() => vi.mocked(accountManagerService.canAccess).mockReset());

  it('passes and marks the request when the account is still assigned', async () => {
    vi.mocked(accountManagerService.canAccess).mockResolvedValue(true);
    const req = mockRequest({ headers: { authorization: `Bearer ${managerToken()}` } }) as unknown as Record<string, unknown>;
    const res = mockResponse();
    const next = mockNext();
    await authMiddleware(req as never, res as never, next);
    expect(accountManagerService.canAccess).toHaveBeenCalledWith(9, 593);
    expect(next).toHaveBeenCalled();
    expect(req['impersonatorRole']).toBe('account_manager');
    expect(req['accountManagerAccessChecked']).toBe(true);
  });

  it('401s with ACCOUNT_ACCESS_REMOVED once the access is gone', async () => {
    vi.mocked(accountManagerService.canAccess).mockResolvedValue(false);
    const res = mockResponse();
    const next = mockNext();
    await authMiddleware(mockRequest({ headers: { authorization: `Bearer ${managerToken()}` } }) as never, res as never, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(401);
    expect((res.body as { code: string }).code).toBe('ACCOUNT_ACCESS_REMOVED');
  });

  it('does not ask for an admin impersonation token, old ones without a role included', async () => {
    const legacy = jwt.sign({ id: '593', email: 'x@example.com', imp: '1' }, jwtConfig.secret, {
      issuer: jwtConfig.issuer, audience: jwtConfig.audience, jwtid: jwtConfig.jwtId, expiresIn: '7d',
    });
    const req = mockRequest({ headers: { authorization: `Bearer ${legacy}` } }) as unknown as Record<string, unknown>;
    const next = mockNext();
    await authMiddleware(req as never, mockResponse() as never, next);
    expect(accountManagerService.canAccess).not.toHaveBeenCalled();
    expect(req['impersonatorRole']).toBe('admin');
    expect(next).toHaveBeenCalled();
  });
});

describe('blockAccountManagerMiddleware', () => {
  it('refuses an account manager session', () => {
    const res = mockResponse();
    const next = mockNext();
    blockAccountManagerMiddleware({ impersonatorRole: 'account_manager' } as never, res as never, next);
    expect(next).not.toHaveBeenCalled();
    expect(res.statusCode).toBe(403);
  });

  it('lets the owner and an admin through', () => {
    for (const req of [{}, { impersonatorRole: 'admin' }]) {
      const next = mockNext();
      blockAccountManagerMiddleware(req as never, mockResponse() as never, next);
      expect(next).toHaveBeenCalled();
    }
  });
});
