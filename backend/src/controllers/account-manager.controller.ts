import type { Request, Response } from 'express';
import { AccountManagerError, accountManagerService } from '../services/account-manager.service.js';
import { logger } from '../utils/logger.js';

function pageOf(req: Request): { search?: string; page: number; perPage: number } {
  const q = req.query as Record<string, unknown>;
  const page = Math.max(1, Number(q['page']) || 1);
  const perPage = Math.min(100, Math.max(1, Number(q['per_page']) || 20));
  const search = typeof q['search'] === 'string' && q['search'].trim() ? q['search'].trim() : undefined;
  return { search, page, perPage };
}

const idParam = (req: Request): number => Number(req.params['id']);

async function respond(res: Response, label: string, work: () => Promise<unknown>): Promise<void> {
  try {
    const data = await work();
    res.json({ success: true, data });
  } catch (err) {
    if (err instanceof AccountManagerError) {
      res.status(err.status).json({ success: false, code: err.code, message: err.message });
      return;
    }
    logger.error(`account-manager: ${label} failed: ${(err as Error).message}`);
    res.status(500).json({ success: false, message: 'Something went wrong. Please try again.' });
  }
}

export const accountManagerController = {
  // ── Admin ──────────────────────────────────────────────────────────────────
  list: (req: Request, res: Response) =>
    respond(res, 'list', () => accountManagerService.list(pageOf(req))),

  invite: (req: Request, res: Response) => {
    const { name, email } = req.body as { name: string; email: string };
    return respond(res, 'invite', () => accountManagerService.invite({ name, email }, Number(req.user!.id)));
  },

  resendInvite: (req: Request, res: Response) =>
    respond(res, 'resend', () => accountManagerService.resendInvite(idParam(req), Number(req.user!.id))),

  setStatus: (req: Request, res: Response) =>
    respond(res, 'status', () => accountManagerService.setStatus(idParam(req), Boolean((req.body as { active: boolean }).active))),

  remove: (req: Request, res: Response) =>
    respond(res, 'remove', () => accountManagerService.remove(idParam(req), Number(req.user!.id))),

  getAccounts: (req: Request, res: Response) =>
    respond(res, 'get accounts', () => accountManagerService.getAccounts(idParam(req))),

  setAccounts: (req: Request, res: Response) =>
    respond(res, 'set accounts', () =>
      accountManagerService.setAccounts(idParam(req), (req.body as { seller_ids: number[] }).seller_ids, Number(req.user!.id))),

  assignable: (req: Request, res: Response) =>
    respond(res, 'assignable', () => accountManagerService.searchAssignable(pageOf(req).search)),

  // ── Invite acceptance (public) ────────────────────────────────────────────
  verifyInvite: (req: Request, res: Response) =>
    respond(res, 'verify invite', async () => {
      const { manager } = await accountManagerService.verifyInvite(String(req.query['token'] ?? ''));
      return { name: manager.name, email: manager.email };
    }),

  acceptInvite: (req: Request, res: Response) => {
    const { token, password } = req.body as { token: string; password: string };
    return respond(res, 'accept invite', () => accountManagerService.acceptInvite(token, password));
  },

  // ── The manager's own portal ──────────────────────────────────────────────
  myAccounts: (req: Request, res: Response) =>
    respond(res, 'my accounts', () => accountManagerService.listMyAccounts(Number(req.user!.id), pageOf(req))),

  enterAccount: (req: Request, res: Response) =>
    respond(res, 'enter account', () => accountManagerService.enterAccount(Number(req.user!.id), idParam(req))),
};
