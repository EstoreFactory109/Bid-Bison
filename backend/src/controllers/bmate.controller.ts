/**
 * bmate.controller.ts — HTTP for B Mate, the admin-only AI assistant. Thin: the rules live in
 * bmate.service.ts. A refusal is a 400 whose message is written for the admin.
 */
import type { Request, Response } from 'express';
import { bmateService, BmateRefused } from '../services/bmate.service.js';
import { logger } from '../utils/logger.js';

function fail(res: Response, err: unknown, where: string): void {
  const message = err instanceof Error ? err.message : String(err);
  const forAdmin = err instanceof BmateRefused;
  if (!forAdmin) logger.error(`bmate: ${where} failed — ${message}`);
  res.status(forAdmin ? 400 : 500).json({
    success: false,
    message: forAdmin ? message : 'B Mate hit a problem. Please try again.',
    data: null,
  });
}

const adminId = (req: Request): number => Number(req.user!.id);

export const bmateController = {
  async accounts(req: Request, res: Response): Promise<void> {
    try {
      const data = await bmateService.searchAccounts(String(req.query['q'] ?? ''));
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'accounts'); }
  },

  async marketplaces(req: Request, res: Response): Promise<void> {
    try {
      const data = await bmateService.marketplaces(Number(req.params['userId']));
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'marketplaces'); }
  },

  async conversations(req: Request, res: Response): Promise<void> {
    try {
      const data = await bmateService.listConversations(Number(req.query['user_id']));
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'conversations'); }
  },

  async conversation(req: Request, res: Response): Promise<void> {
    try {
      const data = await bmateService.getConversation(Number(req.params['id']));
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'conversation'); }
  },

  async chat(req: Request, res: Response): Promise<void> {
    try {
      const b = req.body ?? {};
      const userId = Number(b.user_id);
      const marketplaceId = String(b.marketplace_id ?? '');
      if (!userId || !marketplaceId) throw new BmateRefused('Pick a seller account and marketplace first.');
      const out = await bmateService.chat(adminId(req), {
        conversation_id: b.conversation_id ? Number(b.conversation_id) : null,
        user_id: userId, marketplace_id: marketplaceId, message: String(b.message ?? ''),
      });
      const data = await bmateService.getConversation(out.conversation_id);
      res.json({ success: true, message: 'OK', data });
    } catch (err) { fail(res, err, 'chat'); }
  },

  async decide(req: Request, res: Response): Promise<void> {
    try {
      const approve = req.path.endsWith('/confirm');
      const out = await bmateService.decide(adminId(req), Number(req.params['id']), approve);
      res.json({ success: true, message: out.text, data: out });
    } catch (err) { fail(res, err, 'decide'); }
  },
};
