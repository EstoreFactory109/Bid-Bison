/**
 * bmate.controller.ts — HTTP for B Mate. Reached only by an admin inside a seller's account
 * ("Login as user", switchedAdminMiddleware): the account is the session's user, the admin is
 * the impersonator. Thin: the rules live in bmate.service.ts. A refusal is a 400 whose message
 * is written for the admin.
 */
import type { Request, Response } from 'express';
import { bmateService, bmateSettings, BmateRefused } from '../services/bmate.service.js';
import { logger } from '../utils/logger.js';

function fail(res: Response, err: unknown, where: string): void {
  const message = err instanceof Error ? err.message : String(err);
  const forAdmin = err instanceof BmateRefused;
  if (!forAdmin) logger.error(`bmate: ${where} failed: ${message}`);
  res.status(forAdmin ? 400 : 500).json({
    success: false,
    message: forAdmin ? message : 'B Mate hit a problem. Please try again.',
    data: null,
  });
}

/**
 * Who is talking to B Mate: the staff member inside the account, or the seller themselves
 * (then equal to the account id, which is how the service tells a seller from staff).
 */
const adminId = (req: Request): number => Number(req.impersonated ? req.impersonatorId : req.user!.id);
const accountId = (req: Request): number => Number(req.user!.id);

export const bmateController = {
  async marketplaces(req: Request, res: Response): Promise<void> {
    try {
      const data = await bmateService.marketplaces(accountId(req));
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'marketplaces'); }
  },

  async summary(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      if (!marketplaceId) throw new BmateRefused('Pick a marketplace first.');
      const data = await bmateService.summary(accountId(req), marketplaceId);
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'summary'); }
  },

  /** GET /bmate/settings: this admin's B Mate preferences ("Ask me before small changes"). */
  async settings(req: Request, res: Response): Promise<void> {
    try {
      res.json({ success: true, message: 'OK', data: await bmateSettings.get(adminId(req)) });
    } catch (err) { fail(res, err, 'settings'); }
  },

  /** PUT /bmate/settings { confirm_small_changes: boolean } */
  async saveSettings(req: Request, res: Response): Promise<void> {
    try {
      const v = (req.body ?? {}).confirm_small_changes;
      if (typeof v !== 'boolean') throw new BmateRefused('confirm_small_changes must be true or false.');
      const data = await bmateSettings.set(adminId(req), v);
      logger.info(`bmate: admin ${adminId(req)} set confirm_small_changes=${v}`);
      res.json({ success: true, message: 'Saved.', data });
    } catch (err) { fail(res, err, 'saveSettings'); }
  },

  async conversations(req: Request, res: Response): Promise<void> {
    try {
      const data = await bmateService.listConversations(accountId(req), adminId(req));
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'conversations'); }
  },

  async conversation(req: Request, res: Response): Promise<void> {
    try {
      const data = await bmateService.getConversation(Number(req.params['id']), accountId(req), adminId(req));
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'conversation'); }
  },

  async deleteConversation(req: Request, res: Response): Promise<void> {
    try {
      const data = await bmateService.deleteConversation(Number(req.params['id']), accountId(req), adminId(req));
      logger.info(`bmate: conversation ${data.id} deleted by admin ${adminId(req)} (${data.cancelled} open card(s) cancelled)`);
      res.json({ success: true, message: 'Chat deleted.', data });
    } catch (err) { fail(res, err, 'deleteConversation'); }
  },

  async chat(req: Request, res: Response): Promise<void> {
    try {
      const b = req.body ?? {};
      const marketplaceId = String(b.marketplace_id ?? '');
      if (!marketplaceId) throw new BmateRefused('Pick a marketplace first.');
      const out = await bmateService.chat(adminId(req), {
        conversation_id: b.conversation_id ? Number(b.conversation_id) : null,
        user_id: accountId(req), marketplace_id: marketplaceId, message: String(b.message ?? ''),
      });
      const data = await bmateService.getConversation(out.conversation_id, accountId(req), adminId(req));
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'chat'); }
  },

  /**
   * Same as chat, but streams what B Mate is doing as server-sent events
   * (`step` lines, then `done` with the conversation, or `error`). The answer itself is
   * stored exactly as in chat; this only shows progress while it works.
   */
  async chatStream(req: Request, res: Response): Promise<void> {
    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    // nginx buffers responses by default, which would hold every step until the end.
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();
    const send = (event: string, data: unknown): void => { res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
    try {
      const b = req.body ?? {};
      const marketplaceId = String(b.marketplace_id ?? '');
      if (!marketplaceId) throw new BmateRefused('Pick a marketplace first.');
      send('step', { text: 'Reading the account' });
      const out = await bmateService.chat(adminId(req), {
        conversation_id: b.conversation_id ? Number(b.conversation_id) : null,
        user_id: accountId(req), marketplace_id: marketplaceId, message: String(b.message ?? ''),
      }, (text) => send('step', { text }));
      send('done', await bmateService.getConversation(out.conversation_id, accountId(req), adminId(req)));
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!(err instanceof BmateRefused)) logger.error(`bmate: chatStream failed: ${message}`);
      send('error', { message: err instanceof BmateRefused ? message : 'B Mate hit a problem. Please try again.' });
    } finally {
      res.end();
    }
  },

  /** POST /bmate/tasks: starts the performance analysis in the background; answers at once. */
  async startTask(req: Request, res: Response): Promise<void> {
    try {
      const b = req.body ?? {};
      const marketplaceId = String(b.marketplace_id ?? '');
      if (!marketplaceId) throw new BmateRefused('Pick a marketplace first.');
      const data = await bmateService.startAnalysisTask(adminId(req), accountId(req), {
        marketplace_id: marketplaceId, conversation_id: b.conversation_id ? Number(b.conversation_id) : null,
        days: b.days, start_date: b.start_date, end_date: b.end_date,
      });
      res.status(202).json({ success: true, message: 'Started.', data });
    } catch (err) { fail(res, err, 'startTask'); }
  },

  /** GET /bmate/tasks/:id: status, progress and summary (this account's tasks only). */
  async task(req: Request, res: Response): Promise<void> {
    try {
      const data = await bmateService.getTask(Number(req.params['id']), accountId(req));
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'task'); }
  },

  async decide(req: Request, res: Response): Promise<void> {
    try {
      const approve = req.path.endsWith('/confirm');
      const out = await bmateService.decide(adminId(req), accountId(req), Number(req.params['id']), approve);
      res.json({ success: true, message: out.text, data: out });
    } catch (err) { fail(res, err, 'decide'); }
  },
};
