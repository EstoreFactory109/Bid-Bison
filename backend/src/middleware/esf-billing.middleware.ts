import type { NextFunction, Request, Response } from 'express';
import { esfAccountRepository } from '../repositories/esf-account.repository.js';
import { logger } from '../utils/logger.js';

/**
 * Accounts billed by eStore Factory (users.billing_owner = 'esf') change their plan, card and cancellation there.
 * Bid Bison's own checkout / plan / cancel endpoints answer 409 BILLED_BY_ESF with the page to go to, so the same
 * person is never charged by two Stripe subscriptions. Runs after authMiddleware. Fails open on a DB error (the
 * endpoints still refuse a second live subscription on their own).
 */
export async function esfBillingGuard(req: Request, res: Response, next: NextFunction): Promise<void> {
  try {
    if (req.user && (await esfAccountRepository.isEsfBilled(req.user.id))) {
      res.status(409).json({
        code: 'BILLED_BY_ESF',
        message: 'Your plan and payments are managed in your eStore Factory account.',
        manage_url: process.env['ESF_BILLING_URL'] ?? null,
      });
      return;
    }
  } catch (err) {
    logger.warn(`esfBillingGuard: lookup failed, allowing: ${String(err)}`);
  }
  next();
}

/**
 * ESF_SELF_SERVE_CLOSED=true: everything new goes through eStore Factory. A new sign-up or a new plan bought here
 * answers 403 SELF_SERVE_CLOSED with the eStore Factory page to use. Existing self-serve subscribers keep their renewals,
 * card updates, plan changes, cancellations and the Stripe webhook, which are not behind this guard.
 */
export function selfServeClosed(what: 'signup' | 'purchase') {
  return (_req: Request, res: Response, next: NextFunction): void => {
    if (process.env['ESF_SELF_SERVE_CLOSED'] !== 'true') {
      next();
      return;
    }
    res.status(403).json({
      code: 'SELF_SERVE_CLOSED',
      message: what === 'signup'
        ? 'New Bid Bison accounts are created on eStore Factory.'
        : 'New Bid Bison plans are bought on eStore Factory.',
      url: (what === 'signup' ? process.env['ESF_SIGNUP_URL'] : process.env['ESF_BILLING_URL']) ?? null,
    });
  };
}
