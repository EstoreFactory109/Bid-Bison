import type { Request, Response } from 'express';
import { agencyBroadcastService } from '../services/agency-broadcast.service.js';
import { badRequest, serverError } from '../utils/response.util.js';

export const agencyBroadcastController = {
  // GET /api/v1/agency/broadcast/marketplaces
  async getMarketplaces(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;
      const data = await agencyBroadcastService.getClientMarketplaces(agencyId);
      res.status(200).json({ status: true, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      serverError(res, msg);
    }
  },

  // POST /api/v1/agency/broadcast/ai-strategy
  async broadcastAiStrategy(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;

      const {
        preset_key,
        marketplace_id,
        marketplace_name,
        campaign_type,
        target_acos,
        break_even,
        bid_floor,
        bid_ceiling,
      } = req.body as Record<string, unknown>;

      const normalizedCampaignType = Array.isArray(campaign_type)
        ? (campaign_type as unknown[]).map(String).filter(Boolean)
        : campaign_type != null ? [String(campaign_type)] : [];
      if (!preset_key || !marketplace_id || normalizedCampaignType.length === 0 || target_acos == null) {
        badRequest(res, 'preset_key, marketplace_id, campaign_type, and target_acos are required');
        return;
      }

      const summary = await agencyBroadcastService.broadcastAiStrategy(agencyId, {
        preset_key:       String(preset_key),
        marketplace_id:   String(marketplace_id),
        marketplace_name: marketplace_name != null ? String(marketplace_name) : undefined,
        campaign_type:    normalizedCampaignType,
        target_acos:      Number(target_acos),
        break_even:       break_even != null ? Number(break_even) : undefined,
        bid_floor:        bid_floor  != null ? Number(bid_floor)  : undefined,
        bid_ceiling:      bid_ceiling != null ? Number(bid_ceiling) : undefined,
      });

      res.status(200).json({ status: true, data: summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      serverError(res, msg);
    }
  },

  // POST /api/v1/agency/broadcast/rule
  async broadcastRule(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;
      await agencyBroadcastService.assertAgency(agencyId);

      const body = req.body as Record<string, unknown>;
      if (!body['name'] || !body['rule_type'] || !body['campaign_type']) {
        badRequest(res, 'name, rule_type, and campaign_type are required');
        return;
      }
      if (!Array.isArray(body['sub_rules']) || (body['sub_rules'] as unknown[]).length === 0) {
        badRequest(res, 'sub_rules array is required');
        return;
      }

      // Agency broadcast always applies to ALL marketplaces — ignore any incoming value
      const payload = { ...body, marketplace_id: 'ALL' };
      const summary = await agencyBroadcastService.broadcastRule(agencyId, payload as any);
      res.status(200).json({ status: true, data: summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      serverError(res, msg);
    }
  },

  // GET /api/v1/agency/broadcast/ai-strategy/client-details?preset_key=xxx
  async getAiStrategyClientDetails(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;
      const presetKey = String(req.query['preset_key'] ?? '').trim();
      if (!presetKey) {
        badRequest(res, 'preset_key is required');
        return;
      }
      const data = await agencyBroadcastService.getAiStrategyClientDetails(agencyId, presetKey);
      res.status(200).json({ status: true, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      serverError(res, msg);
    }
  },

  // GET /api/v1/agency/broadcast/applied-strategies
  async getAppliedStrategies(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;
      const data = await agencyBroadcastService.getAppliedStrategies(agencyId);
      res.status(200).json({ status: true, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      serverError(res, msg);
    }
  },

  // DELETE /api/v1/agency/broadcast/ai-strategy?preset_key=xxx
  async deleteAgencyStrategy(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;
      const presetKey = String(req.query['preset_key'] ?? '').trim();
      if (!presetKey) {
        badRequest(res, 'preset_key is required');
        return;
      }
      const data = await agencyBroadcastService.deleteAgencyStrategy(agencyId, presetKey);
      res.status(200).json({ status: true, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      serverError(res, msg);
    }
  },

  // GET /api/v1/agency/broadcast/applied-rules
  async getAppliedRules(req: Request, res: Response): Promise<void> {
    try {
      const data = await agencyBroadcastService.getAppliedRules(req.user!.id);
      res.status(200).json({ status: true, data });
    } catch (err) {
      serverError(res, err instanceof Error ? err.message : 'Something went wrong');
    }
  },

  // GET /api/v1/agency/broadcast/rule/details?name=xxx
  async getRuleDetails(req: Request, res: Response): Promise<void> {
    try {
      const ruleName = String(req.query['name'] ?? '').trim();
      if (!ruleName) { badRequest(res, 'name is required'); return; }
      const data = await agencyBroadcastService.getRuleDetails(req.user!.id, ruleName);
      if (!data) { res.status(404).json({ status: false, message: 'Rule not found in any client' }); return; }
      res.status(200).json({ status: true, data });
    } catch (err) {
      serverError(res, err instanceof Error ? err.message : 'Something went wrong');
    }
  },

  // GET /api/v1/agency/broadcast/rule/client-details?name=xxx
  async getRuleClientDetails(req: Request, res: Response): Promise<void> {
    try {
      const ruleName = String(req.query['name'] ?? '').trim();
      if (!ruleName) { badRequest(res, 'name is required'); return; }
      const data = await agencyBroadcastService.getRuleClientDetails(req.user!.id, ruleName);
      res.status(200).json({ status: true, data });
    } catch (err) {
      serverError(res, err instanceof Error ? err.message : 'Something went wrong');
    }
  },

  // PUT /api/v1/agency/broadcast/rule/status?name=xxx&status=ACTIVE|INACTIVE
  async updateAgencyRuleStatus(req: Request, res: Response): Promise<void> {
    try {
      const ruleName = String(req.query['name'] ?? '').trim();
      const status = String(req.query['status'] ?? '').trim().toUpperCase();
      if (!ruleName) { badRequest(res, 'name is required'); return; }
      if (status !== 'ACTIVE' && status !== 'INACTIVE') { badRequest(res, 'status must be ACTIVE or INACTIVE'); return; }
      const data = await agencyBroadcastService.updateAgencyRuleStatus(req.user!.id, ruleName, status as 'ACTIVE' | 'INACTIVE');
      res.status(200).json({ status: true, data });
    } catch (err) {
      serverError(res, err instanceof Error ? err.message : 'Something went wrong');
    }
  },

  // DELETE /api/v1/agency/broadcast/rule?name=xxx
  async deleteAgencyRule(req: Request, res: Response): Promise<void> {
    try {
      const ruleName = String(req.query['name'] ?? '').trim();
      if (!ruleName) { badRequest(res, 'name is required'); return; }
      const data = await agencyBroadcastService.deleteAgencyRule(req.user!.id, ruleName);
      res.status(200).json({ status: true, data });
    } catch (err) {
      serverError(res, err instanceof Error ? err.message : 'Something went wrong');
    }
  },

  // POST /api/v1/agency/broadcast/day-parting
  async broadcastDayParting(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;

      const body = req.body as Record<string, unknown>;
      if (!body['name'] || !body['marketplace_id'] || !body['campaign_type']) {
        badRequest(res, 'name, marketplace_id, and campaign_type are required');
        return;
      }
      if (!Array.isArray(body['dayparting_configuration']) || (body['dayparting_configuration'] as unknown[]).length === 0) {
        badRequest(res, 'dayparting_configuration is required');
        return;
      }

      const summary = await agencyBroadcastService.broadcastDayParting(agencyId, {
        name:                     String(body['name']),
        campaign_type:            String(body['campaign_type']),
        marketplace_id:           String(body['marketplace_id']),
        days_data:                (body['days_data'] as object) ?? {},
        timing_data:              (body['timing_data'] as object) ?? {},
        dayparting_configuration: body['dayparting_configuration'] as any[],
      });

      res.status(200).json({ status: true, data: summary });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      serverError(res, msg);
    }
  },
};
