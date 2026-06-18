/**
 * rule-preset.controller.ts — HTTP layer for the "AI Strategies" feature (additive).
 * Mirrors the response envelope used by advertising.controller.ts.
 */

import type { Request, Response } from 'express';
import { rulePresetService, type ApplyPresetInput, type BulkApplyPresetInput } from '../services/rule-preset.service.js';

export const rulePresetController = {
  // GET /api/v1/rule-presets
  listPresets(_req: Request, res: Response): void {
    try {
      const data = rulePresetService.listPresets();
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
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
        target_acos: Number(body.target_acos),
        break_even: body.break_even !== undefined ? Number(body.break_even) : undefined,
      });
      res.status(201).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      const status = /required|unknown preset|greater than|valid/i.test(msg) ? 400 : 500;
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
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-presets/active?marketplace_id=...
  async listActive(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.query as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await rulePresetService.listActiveStrategies(req.user!.id, marketplace_id);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PATCH /api/v1/rule-presets/:id/status
  async setStatus(req: Request, res: Response): Promise<void> {
    try {
      const masterRuleId = Number(req.params['id']);
      const { rule_status } = req.body as { rule_status?: string };
      const normalized = String(rule_status ?? '').toUpperCase();
      if (!masterRuleId || (normalized !== 'ACTIVE' && normalized !== 'INACTIVE')) {
        res.status(400).json({ success: false, message: 'Strategy id and rule_status (ACTIVE|INACTIVE) are required' });
        return;
      }
      const data = await rulePresetService.setStrategyStatus(req.user!.id, masterRuleId, normalized);
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      const status = msg.includes('not found') ? 404 : 500;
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
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      const status = msg.includes('not found') ? 404 : 500;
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
        target_acos: Number(body.target_acos),
        break_even: body.break_even !== undefined ? Number(body.break_even) : undefined,
      });
      res.status(201).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },
};
