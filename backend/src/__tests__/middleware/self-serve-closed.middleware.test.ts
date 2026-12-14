/**
 * ESF_SELF_SERVE_CLOSED: new sign-ups and new plans go to eStore Factory; nothing changes while it is off.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { Request, Response } from 'express';
import { selfServeClosed } from '../../middleware/esf-billing.middleware.js';

const run = (what: 'signup' | 'purchase') => {
  const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Response;
  const next = vi.fn();
  selfServeClosed(what)({} as Request, res, next);
  return { res, next };
};

afterEach(() => vi.unstubAllEnvs());

describe('selfServeClosed', () => {
  it('lets everything through while the switch is off', () => {
    vi.stubEnv('ESF_SELF_SERVE_CLOSED', '');
    const { next, res } = run('signup');
    expect(next).toHaveBeenCalled();
    expect(res.status).not.toHaveBeenCalled();
  });

  it('sends a new sign-up and a new plan to eStore Factory when it is on', () => {
    vi.stubEnv('ESF_SELF_SERVE_CLOSED', 'true');
    vi.stubEnv('ESF_SIGNUP_URL', 'https://app.example.com/sign-up/');
    vi.stubEnv('ESF_BILLING_URL', 'https://app.example.com/account/');
    const signup = run('signup');
    expect(signup.next).not.toHaveBeenCalled();
    expect(signup.res.status).toHaveBeenCalledWith(403);
    expect(signup.res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SELF_SERVE_CLOSED', url: 'https://app.example.com/sign-up/' }));
    const purchase = run('purchase');
    expect(purchase.res.json).toHaveBeenCalledWith(expect.objectContaining({ code: 'SELF_SERVE_CLOSED', url: 'https://app.example.com/account/' }));
  });
});
