/**
 * ai-activity.controller.ts — HTTP for the seller-facing "AI is working" screens. Thin: the
 * numbers come from ai-activity.service.ts. Read-only.
 */

import type { Request, Response } from 'express';
import { userRepository } from '../repositories/user.repository.js';
import { aiActivityService } from '../services/ai-activity.service.js';
import { aiImpactService } from '../services/ai-impact.service.js';
import { logger } from '../utils/logger.js';

class BadRequest extends Error {}

async function context(req: Request): Promise<{ dbName: string; marketplaceId: string }> {
  const marketplaceId = String(req.query['marketplace_id'] ?? (req.body as Record<string, unknown> | undefined)?.['marketplace_id'] ?? '');
  if (!marketplaceId) throw new BadRequest('marketplace_id is required.');
  const user = await userRepository.findById(Number(req.user!.id));
  if (!user?.db_name) throw new BadRequest('No data is available for this account yet.');
  return { dbName: user.db_name, marketplaceId };
}

function fail(res: Response, err: unknown, where: string): void {
  const bad = err instanceof BadRequest;
  if (!bad) logger.error(`ai-activity: ${where} failed - ${err instanceof Error ? err.message : String(err)}`);
  res.status(bad ? 400 : 500).json({
    success: false,
    message: bad ? (err as Error).message : 'Something went wrong. Please try again.',
    data: null,
  });
}

export const aiActivityController = {
  // GET /ai-activity/settings
  async settings(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      res.json({ success: true, message: 'OK', data: await aiActivityService.settings(dbName, marketplaceId) });
    } catch (err) {
      fail(res, err, 'settings');
    }
  },

  // PUT /ai-activity/settings { marketplace_id, holdout_enabled }
  async saveSettings(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      const v = (req.body as Record<string, unknown> | undefined)?.['holdout_enabled'];
      if (typeof v !== 'boolean') throw new BadRequest('holdout_enabled must be true or false.');
      const data = await aiActivityService.saveSettings(dbName, marketplaceId, { holdout_enabled: v });
      res.json({ success: true, message: v ? 'The comparison group is on.' : 'The comparison group is off. Every keyword can now be changed by the AI.', data });
    } catch (err) {
      fail(res, err, 'save-settings');
    }
  },

  // PUT /ai-activity/locks { marketplace_id, ids: string[], locked: boolean, ad_type? }
  async setLocks(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      const body = (req.body ?? {}) as Record<string, unknown>;
      const ids = Array.isArray(body['ids']) ? body['ids'].map(String) : [];
      if (!ids.length) throw new BadRequest('Choose at least one keyword.');
      if (typeof body['locked'] !== 'boolean') throw new BadRequest('locked must be true or false.');
      const data = await aiActivityService.setLocks(dbName, marketplaceId, ids, body['locked'], Number(req.user!.id), body['ad_type'] == null ? null : String(body['ad_type']));
      res.json({ success: true, message: body['locked'] ? 'Locked: the AI will not change these.' : 'Unlocked: the AI may change these again.', data });
    } catch (err) {
      fail(res, err, 'locks');
    }
  },

  // POST /ai-activity/check-now — run the AI check on every active AI strategy now.
  async checkNow(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      const r = await aiActivityService.checkNow(String(req.user!.id), dbName, marketplaceId);
      if (!r.started && r.reason === 'none') throw new BadRequest(r.message);
      res.status(r.started ? 202 : 200).json({ success: true, message: r.message, data: r });
    } catch (err) {
      fail(res, err, 'check-now');
    }
  },

  // GET /ai-activity/summary — the header pill and the scoreboard.
  async summary(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      res.json({ success: true, message: 'OK', data: await aiActivityService.summary(dbName, marketplaceId) });
    } catch (err) {
      fail(res, err, 'summary');
    }
  },

  // GET /ai-activity/checks — the timeline, newest first.
  async checks(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      const limit = Number(req.query['limit']);
      res.json({
        success: true, message: 'OK',
        data: await aiActivityService.checks(dbName, marketplaceId, Number.isFinite(limit) && limit > 0 ? limit : 20),
      });
    } catch (err) {
      fail(res, err, 'checks');
    }
  },

  // GET /ai-activity/retention — whole-account results, for the locked screen / banner / cancel dialog.
  async retention(req: Request, res: Response): Promise<void> {
    try {
      const user = await userRepository.findById(Number(req.user!.id));
      if (!user?.db_name) throw new BadRequest('No data is available for this account yet.');
      res.json({ success: true, message: 'OK', data: await aiActivityService.retention(user.db_name) });
    } catch (err) {
      fail(res, err, 'retention');
    }
  },

  // GET /ai-activity/timeline — the AI's diary.
  async timeline(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      const limit = Number(req.query['limit']);
      res.json({
        success: true, message: 'OK',
        data: await aiActivityService.timeline(dbName, marketplaceId, Number.isFinite(limit) && limit > 0 ? limit : 40),
      });
    } catch (err) {
      fail(res, err, 'timeline');
    }
  },

  // GET /ai-activity/impact: the AI's bid changes against the keywords it left alone (diff in diff).
  async impact(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      res.json({ success: true, message: 'OK', data: await aiImpactService.impact(dbName, marketplaceId) });
    } catch (err) {
      fail(res, err, 'impact');
    }
  },

  // GET /ai-activity/scoreboard — saved money, found keywords, before/after, success rate.
  async scoreboard(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      res.json({ success: true, message: 'OK', data: await aiActivityService.scoreboard(dbName, marketplaceId) });
    } catch (err) {
      fail(res, err, 'scoreboard');
    }
  },

  // GET /ai-activity/checks/:id — one check, keyword by keyword.
  async check(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) throw new BadRequest('That check was not found.');
      const data = await aiActivityService.check(dbName, marketplaceId, id);
      if (!data) throw new BadRequest('That check was not found.');
      res.json({ success: true, message: 'OK', data });
    } catch (err) {
      fail(res, err, 'check');
    }
  },

  // GET /ai-activity/entities?ids=a,b,c — the latest AI decision per keyword/target.
  async entities(req: Request, res: Response): Promise<void> {
    try {
      const { dbName, marketplaceId } = await context(req);
      const ids = String(req.query['ids'] ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      res.json({ success: true, message: 'OK', data: await aiActivityService.entities(dbName, marketplaceId, ids) });
    } catch (err) {
      fail(res, err, 'entities');
    }
  },
};
