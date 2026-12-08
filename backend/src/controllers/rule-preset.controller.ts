/**
 * rule-preset.controller.ts — HTTP layer for the "AI Strategies" feature (additive).
 * Mirrors the response envelope used by advertising.controller.ts.
 */

import type { Request, Response } from 'express';
import { KEEP_ALL_MAX_CAMPAIGNS, rulePresetService, StrategyConflictError, type ApplyPresetInput, type BulkApplyPresetInput } from '../services/rule-preset.service.js';
import { logger } from '../utils/logger.js';
import { clientErrorMessage } from '../utils/client-error.util.js';

/**
 * 409 with the campaigns in the way and the strategies that run them, so the page can ask
 * which strategy should own each one. True when it answered.
 */
export function sendStrategyConflict(err: unknown, res: Response): boolean {
  if (!(err instanceof StrategyConflictError)) return false;
  res.status(409).json({ success: false, code: err.code, message: err.message, conflicts: err.conflicts });
  return true;
}

/** `take_over_campaign_ids` (and similar id lists) from a request body; anything else is undefined. */
export const idList = (v: unknown): string[] | undefined =>
  Array.isArray(v) ? v.map(String).filter(Boolean) : undefined;

export const rulePresetController = {
  // GET /api/v1/rule-presets/overlaps?marketplace_id=
  async listOverlaps(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String((req.query as { marketplace_id?: string }).marketplace_id ?? '');
      if (!marketplaceId) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await rulePresetService.listOverlaps(req.user!.id, marketplaceId);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      logger.error(`listOverlaps: failed for user ${req.user!.id}: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Could not read the strategies.') });
    }
  },

  // GET /api/v1/rule-presets/campaign-owners?marketplace_id=
  async listCampaignOwners(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String((req.query as { marketplace_id?: string }).marketplace_id ?? '');
      if (!marketplaceId) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await rulePresetService.listCampaignOwners(req.user!.id, marketplaceId);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      logger.error(`listCampaignOwners: failed for user ${req.user!.id}: ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Could not read the strategies.') });
    }
  },

  // POST /api/v1/rule-presets/overlaps/resolve { marketplace_id, campaign_id, keep_master_id }
  async resolveOverlap(req: Request, res: Response): Promise<void> {
    try {
      const b = req.body as { marketplace_id?: string; campaign_id?: string; keep_master_id?: number };
      if (!b.marketplace_id || !b.campaign_id || !Number(b.keep_master_id)) {
        res.status(400).json({ success: false, message: 'marketplace_id, campaign_id and keep_master_id are required' });
        return;
      }
      const data = await rulePresetService.resolveOverlap(req.user!.id, {
        marketplace_id: String(b.marketplace_id), campaign_id: String(b.campaign_id), keep_master_id: Number(b.keep_master_id),
      });
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      if (sendStrategyConflict(err, res)) return;
      const msg = clientErrorMessage(err, 'Could not change the strategies.');
      const status = /not switched on/.test(msg) ? 409 : 500;
      if (status === 500) logger.error(`resolveOverlap: failed for user ${req.user!.id}: ${msg}`);
      res.status(status).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/rule-presets/overlaps/resolve-all
  async resolveOverlapAll(req: Request, res: Response): Promise<void> {
    try {
      const b = req.body as { marketplace_id?: string; keep_master_id?: number; campaign_ids?: unknown; dry_run?: unknown };
      const ids = Array.isArray(b.campaign_ids)
        ? [...new Set(b.campaign_ids.filter((x) => (typeof x === 'string' || typeof x === 'number') && String(x).trim() !== '').map(String))]
        : [];
      if (!b.marketplace_id || !Number(b.keep_master_id) || !ids.length) {
        res.status(400).json({ success: false, message: 'marketplace_id, keep_master_id and campaign_ids are required' });
        return;
      }
      if (ids.length > KEEP_ALL_MAX_CAMPAIGNS) {
        res.status(400).json({ success: false, message: `At most ${KEEP_ALL_MAX_CAMPAIGNS} campaigns at a time.` });
        return;
      }
      if (b.dry_run !== undefined && typeof b.dry_run !== 'boolean') {
        res.status(400).json({ success: false, message: 'dry_run must be true or false' });
        return;
      }
      const data = await rulePresetService.resolveOverlapAll(req.user!.id, {
        // Writes only when asked in so many words: a request without dry_run is a preview.
        marketplace_id: String(b.marketplace_id), keep_master_id: Number(b.keep_master_id), campaign_ids: ids, dry_run: b.dry_run !== false,
      });
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      if (sendStrategyConflict(err, res)) return;
      const msg = clientErrorMessage(err, 'Could not change the strategies.');
      const status = /not switched on/.test(msg) ? 409 : 500;
      if (status === 500) logger.error(`resolveOverlapAll: failed for user ${req.user!.id}: ${msg}`);
      res.status(status).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-presets
  listPresets(_req: Request, res: Response): void {
    try {
      const data = rulePresetService.listPresets();
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/rule-presets/apply
  async applyPreset(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as ApplyPresetInput;
      if (!body.preset_key || !body.marketplace_id || !body.campaign_id) {
        res.status(400).json({ success: false, message: 'preset_key, marketplace_id and campaign_id are required' });
        return;
      }
      if (body.target_acos === undefined || body.target_acos === null) {
        res.status(400).json({ success: false, message: 'target_acos is required to start the automation.' });
        return;
      }
      const data = await rulePresetService.applyPreset(req.user!.id, {
        ...body,
        take_over_campaign_ids: idList(body.take_over_campaign_ids),
        target_acos: Number(body.target_acos),
        break_even: body.break_even !== undefined ? Number(body.break_even) : undefined,
      });
      logger.info(`applyPreset: applied for user ${req.user!.id}`, {
        preset_key: body.preset_key, marketplace_id: body.marketplace_id, campaign_id: body.campaign_id,
      });
      res.status(201).json({ success: true, message: data.message, data });
    } catch (err) {
      if (sendStrategyConflict(err, res)) return;
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = /required|unknown preset|greater than|valid/i.test(msg) ? 400 : 500;
      const b = req.body as Partial<ApplyPresetInput>;
      logger.error(`applyPreset: failed for user ${req.user!.id}`, {
        preset_key: b?.preset_key, marketplace_id: b?.marketplace_id, campaign_id: b?.campaign_id, error: msg,
      });
      res.status(status).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/rule-presets/:id/preview
  async previewStrategy(req: Request, res: Response): Promise<void> {
    try {
      const masterRuleId = Number(req.params['id']);
      const { marketplace_id } = req.body as { marketplace_id?: string };
      if (!masterRuleId || !marketplace_id) {
        res.status(400).json({ success: false, message: 'Strategy id and marketplace_id are required' });
        return;
      }
      const data = await rulePresetService.previewStrategy(req.user!.id, masterRuleId, marketplace_id);
      res.status(202).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-presets/active?marketplace_id=...
  // marketplace_id is optional; pass 'ALL' (or omit) to get strategies across all marketplaces.
  async listActive(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.query as { marketplace_id?: string };
      const data = await rulePresetService.listActiveStrategies(req.user!.id, marketplace_id ?? 'ALL', { hideReplaced: true });
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-presets/:id/insights
  async insights(req: Request, res: Response): Promise<void> {
    try {
      const masterRuleId = Number(req.params['id']);
      if (!masterRuleId) { res.status(400).json({ success: false, message: 'Strategy id is required' }); return; }
      const data = await rulePresetService.getInsights(req.user!.id, masterRuleId);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : 500;
      if (status === 500) logger.error(`strategy insights: failed for user ${req.user!.id}: ${msg}`);
      res.status(status).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/rule-presets/:id/change
  async changeStrategy(req: Request, res: Response): Promise<void> {
    try {
      const masterRuleId = Number(req.params['id']);
      const body = req.body as {
        marketplace_id?: string; preset_key?: string;
        target_acos?: number; break_even?: number; bid_floor?: number; bid_ceiling?: number;
      };
      if (!masterRuleId || !body.preset_key) {
        res.status(400).json({ success: false, message: 'Strategy id and preset_key are required' });
        return;
      }
      const num = (v: unknown): number | undefined => (v === undefined || v === null || v === '' ? undefined : Number(v));
      const data = await rulePresetService.changeStrategy(req.user!.id, masterRuleId, {
        marketplace_id: String(body.marketplace_id ?? ''),
        preset_key: body.preset_key,
        target_acos: num(body.target_acos),
        break_even: num(body.break_even),
        bid_floor: num(body.bid_floor),
        bid_ceiling: num(body.bid_ceiling),
      });
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404
        : /required|unknown preset|greater than|valid|different kind|already|Autopilot/i.test(msg) ? 400 : 500;
      if (status === 500) logger.error(`changeStrategy: failed for user ${req.user!.id}: ${msg}`);
      res.status(status).json({ success: false, message: msg });
    }
  },

  // PATCH /api/v1/rule-presets/:id/status
  async setStatus(req: Request, res: Response): Promise<void> {
    try {
      const masterRuleId = Number(req.params['id']);
      const { rule_status, take_over_campaign_ids } = req.body as { rule_status?: string; take_over_campaign_ids?: unknown };
      const normalized = String(rule_status ?? '').toUpperCase();
      if (!masterRuleId || (normalized !== 'ACTIVE' && normalized !== 'INACTIVE')) {
        res.status(400).json({ success: false, message: 'Strategy id and rule_status (ACTIVE|INACTIVE) are required' });
        return;
      }
      const data = await rulePresetService.setStrategyStatus(req.user!.id, masterRuleId, normalized, {
        take_over_campaign_ids: idList(take_over_campaign_ids),
      });
      logger.info(`setStatus: applied for user ${req.user!.id}`, { rule_id: masterRuleId, rule_status: normalized });
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      if (sendStrategyConflict(err, res)) return;
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : 500;
      logger.error(`setStatus: failed for user ${req.user!.id}`, { rule_id: Number(req.params['id']), error: msg });
      res.status(status).json({ success: false, message: msg });
    }
  },

  // DELETE /api/v1/rule-presets/:id
  async deleteStrategy(req: Request, res: Response): Promise<void> {
    try {
      const masterRuleId = Number(req.params['id']);
      if (!masterRuleId) {
        res.status(400).json({ success: false, message: 'Strategy id is required' });
        return;
      }
      const data = await rulePresetService.deleteStrategy(req.user!.id, masterRuleId);
      logger.info(`deleteStrategy: applied for user ${req.user!.id}`, { rule_id: masterRuleId });
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : 500;
      logger.error(`deleteStrategy: failed for user ${req.user!.id}`, { rule_id: Number(req.params['id']), error: msg });
      res.status(status).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/rule-presets/bulk-apply
  async bulkApplyPreset(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as BulkApplyPresetInput;
      if (!body.preset_key || !body.marketplace_id || !Array.isArray(body.campaigns) || body.campaigns.length === 0) {
        res.status(400).json({ success: false, message: 'preset_key, marketplace_id and campaigns[] are required' });
        return;
      }
      if (body.target_acos === undefined || body.target_acos === null) {
        res.status(400).json({ success: false, message: 'target_acos is required' });
        return;
      }
      const data = await rulePresetService.bulkApplyPreset(req.user!.id, {
        ...body,
        take_over_campaign_ids: idList(body.take_over_campaign_ids),
        target_acos: Number(body.target_acos),
        break_even: body.break_even !== undefined ? Number(body.break_even) : undefined,
      });
      logger.info(`bulkApplyPreset: applied for user ${req.user!.id}`, {
        preset_key: body.preset_key, marketplace_id: body.marketplace_id, campaigns: body.campaigns.length,
      });
      res.status(201).json({ success: true, message: data.message, data });
    } catch (err) {
      if (sendStrategyConflict(err, res)) return;
      const msg = clientErrorMessage(err, 'Something went wrong');
      const b = req.body as Partial<BulkApplyPresetInput>;
      logger.error(`bulkApplyPreset: failed for user ${req.user!.id}`, {
        preset_key: b?.preset_key, marketplace_id: b?.marketplace_id, error: msg,
      });
      res.status(500).json({ success: false, message: msg });
    }
  },
};
