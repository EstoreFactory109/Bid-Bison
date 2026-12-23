import { Router, type NextFunction, type Request, type Response } from 'express';
import { esfAuth } from '../lib/esf-auth.js';
import { internalController } from '../controllers/internal.controller.js';

/**
 * eStore Factory -> Bid Bison (mounted at /internal/v1, outside /api/v1 and its user login).
 * Every call carries a 5-minute RS256 token signed by eStore Factory (aud 'bidbison') with the scope it needs.
 * Off (503) until ESF_BASE_URL is set.
 */
const router = Router();

const requireEsf = (scope: string) => (req: Request, res: Response, next: NextFunction): void => {
  const auth = esfAuth();
  if (!auth) {
    res.status(503).json({ error: 'temporarily_unavailable', message: 'eStore Factory is not configured (ESF_BASE_URL)' });
    return;
  }
  auth.requireService(scope)(req, res, next).catch(next);
};

router.post('/accounts/check', requireEsf('accounts:read'), internalController.checkAccount);
router.post('/accounts/data-status', requireEsf('accounts:read'), internalController.dataStatus);
router.post('/accounts/export', requireEsf('accounts:export'), internalController.exportAccounts);
router.post('/accounts/link', requireEsf('accounts:write'), internalController.linkAccount);
router.post('/accounts/close', requireEsf('accounts:write'), internalController.closeAccount);
router.post('/accounts/served', requireEsf('accounts:write'), internalController.setServed);
router.post('/accounts/connections', requireEsf('accounts:export'), internalController.exportConnections);
router.post('/accounts', requireEsf('accounts:write'), internalController.provisionAccount);
router.post('/billing-state', requireEsf('billing:write'), internalController.billingState);
router.post('/data/ads-reports', requireEsf('data:read'), internalController.adsReports);
router.post('/data/ads-rows', requireEsf('data:read'), internalController.adsRows);
router.post('/data/ads-product-groups', requireEsf('data:read'), internalController.adsProductGroups);
router.post('/data/documents', requireEsf('data:write'), internalController.sharedDocument);
router.post('/data/state', requireEsf('data:write'), internalController.dataState);
router.post('/ping', requireEsf('system:ping'), internalController.ping);

export default router;
