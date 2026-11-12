import { Router } from 'express';
import { z } from 'zod';
import { authMiddleware } from '../middleware/auth.middleware.js';
import { adminMiddleware } from '../middleware/admin.middleware.js';
import { accountManagerMiddleware } from '../middleware/account-manager.middleware.js';
import { authLimiter } from '../middleware/rate-limit.middleware.js';
import { validate } from '../middleware/validate.middleware.js';
import { accountManagerController as c } from '../controllers/account-manager.controller.js';

/**
 * Account managers (services/account-manager.service.ts). Every route carries its own
 * guards (no router.use), so the public invite routes are reachable without a token.
 * Mounted right after the auth routes, above every router that applies auth to all paths.
 */
const router = Router();

const admin = [authMiddleware, adminMiddleware] as const;
const manager = [authMiddleware, accountManagerMiddleware] as const;

const IdParams = z.object({ id: z.coerce.number().int().positive() });
const InviteBody = z.object({
  name:  z.string().trim().min(1, 'Name is required').max(255),
  email: z.string().trim().email('Enter a valid email address').max(255),
});
const AccountsBody = z.object({ seller_ids: z.array(z.coerce.number().int().positive()).max(5000) });
const StatusBody = z.object({ active: z.boolean() });
const AcceptBody = z.object({
  token:    z.string().min(10).max(200),
  password: z.string().min(8, 'Password must be at least 8 characters').max(200),
});

// ── Admin ──────────────────────────────────────────────────────────────────
// Specific sub-paths before /:id.
router.get('/admin/account-managers/assignable-accounts', ...admin, c.assignable);
router.get('/admin/account-managers',                     ...admin, c.list);
router.post('/admin/account-managers/invite',             ...admin, validate({ body: InviteBody }), c.invite);
router.post('/admin/account-managers/:id/resend-invite',  ...admin, validate({ params: IdParams }), c.resendInvite);
router.get('/admin/account-managers/:id/accounts',        ...admin, validate({ params: IdParams }), c.getAccounts);
router.put('/admin/account-managers/:id/accounts',        ...admin, validate({ params: IdParams, body: AccountsBody }), c.setAccounts);
router.post('/admin/account-managers/:id/status',         ...admin, validate({ params: IdParams, body: StatusBody }), c.setStatus);
router.delete('/admin/account-managers/:id',              ...admin, validate({ params: IdParams }), c.remove);

// ── Invite acceptance (public, rate limited) ───────────────────────────────
router.get('/account-manager/invite',         authLimiter, c.verifyInvite);
router.post('/account-manager/invite/accept', authLimiter, validate({ body: AcceptBody }), c.acceptInvite);

// ── The manager's own portal ───────────────────────────────────────────────
router.get('/account-manager/accounts',            ...manager, c.myAccounts);
router.get('/account-manager/accounts/:id/switch', ...manager, validate({ params: IdParams }), c.enterAccount);

export default router;
