import type { Request, Response } from 'express';
import { aiOptimizationService } from '../services/ai-optimization.service.js';
import { computeStructuralInsight } from '../services/structural-insight.service.js';
import { getDefaultDateRange } from '../utils/date-range.util.js';
import { logger } from '../utils/logger.js';
import type { SimulationInput, SimulationType } from '../types/advertising.types.js';
import { userRepository } from '../repositories/user.repository.js';

function getDateRange(req: Request): { startDate: string; endDate: string } {
  const defaults = getDefaultDateRange();
  return {
    startDate: String(req.query['start_date'] ?? defaults.start_date),
    endDate:   String(req.query['end_date']   ?? defaults.end_date),
  };
}

function requireMarketplace(req: Request, res: Response): string | null {
  const id = String(req.query['marketplace_id'] ?? '');
  if (!id) {
    res.status(400).json({ error: 'marketplace_id is required' });
    return null;
  }
  return id;
}

async function resolveDbName(userId: string): Promise<string | null> {
  const user = await userRepository.findById(userId);
  return user?.db_name ?? null;
}

export class AiController {

  // GET /api/v1/ai/campaigns/health
  async getCampaignHealth(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req, res);
      if (!marketplaceId) return;

      const { startDate, endDate } = getDateRange(req);
      const campaignId = req.query['campaign_id'] ? String(req.query['campaign_id']) : undefined;
      const dbName = await resolveDbName(req.user!.id) ?? '';
      if (!dbName) { res.status(404).json({ error: 'User database not found' }); return; }

      const { scores, portfolioScore } = await aiOptimizationService.scoreCampaigns(
        dbName, marketplaceId, startDate, endDate, campaignId,
      );

      res.json({
        portfolioScore,
        count:  scores.length,
        scores,
        period: { startDate, endDate },
      });
    } catch (err) {
      logger.error('ai: getCampaignHealth failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to compute campaign health scores' });
    }
  }

  // POST /api/v1/ai/recommendations
  async getRecommendations(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as {
        marketplace_id?: string;
        start_date?: string;
        end_date?: string;
      };

      const marketplaceId = body.marketplace_id;
      if (!marketplaceId) {
        res.status(400).json({ error: 'marketplace_id is required' });
        return;
      }

      const defaults   = getDefaultDateRange();
      const startDate  = body.start_date ?? defaults.start_date;
      const endDate    = body.end_date   ?? defaults.end_date;
      const dbName = await resolveDbName(req.user!.id) ?? '';
      if (!dbName) { res.status(404).json({ error: 'User database not found' }); return; }
      const userId = req.user!.id;

      const recommendations = await aiOptimizationService.generateRecommendations(
        dbName, userId, marketplaceId, startDate, endDate,
      );

      res.json({
        count:  recommendations.length,
        recommendations,
        period: { startDate, endDate },
      });
    } catch (err) {
      logger.error('ai: getRecommendations failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to generate recommendations' });
    }
  }

  // GET /api/v1/ai/anomalies
  async detectAnomalies(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req, res);
      if (!marketplaceId) return;

      const { startDate, endDate } = getDateRange(req);
      const baselineStart = req.query['baseline_start'] ? String(req.query['baseline_start']) : undefined;
      const baselineEnd   = req.query['baseline_end']   ? String(req.query['baseline_end'])   : undefined;
      const dbName = await resolveDbName(req.user!.id) ?? '';
      if (!dbName) { res.status(404).json({ error: 'User database not found' }); return; }

      const result = await aiOptimizationService.detectAnomalies(
        dbName, marketplaceId, startDate, endDate, baselineStart, baselineEnd,
      );

      res.json(result);
    } catch (err) {
      logger.error('ai: detectAnomalies failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to detect anomalies' });
    }
  }

  // POST /api/v1/ai/simulate
  async runSimulation(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as {
        marketplace_id?: string;
        campaign_id?:    string;
        campaign_name?:  string;
        simulation_type?: string;
        adjustment?: {
          bid_change_percent?:    number;
          budget_change_percent?: number;
          new_budget?:            number;
        };
        start_date?: string;
        end_date?:   string;
        current_metrics?: Record<string, number>;
      };

      if (!body.marketplace_id || !body.campaign_id || !body.simulation_type) {
        res.status(400).json({ error: 'marketplace_id, campaign_id, simulation_type are required' });
        return;
      }

      const VALID_TYPES = new Set(['bid_adjustment', 'budget_change', 'spend_reallocation']);
      if (!VALID_TYPES.has(body.simulation_type)) {
        res.status(400).json({ error: `simulation_type must be one of: ${[...VALID_TYPES].join(', ')}` });
        return;
      }

      const dbName = await resolveDbName(req.user!.id) ?? '';
      if (!dbName) { res.status(404).json({ error: 'User database not found' }); return; }
      const defaults   = getDefaultDateRange();
      const startDate  = body.start_date ?? defaults.start_date;
      const endDate    = body.end_date   ?? defaults.end_date;

      const input: SimulationInput = {
        campaignId:     body.campaign_id,
        campaignName:   body.campaign_name ?? body.campaign_id,
        simulationType: body.simulation_type as SimulationType,
        currentMetrics: {
          impressions: body.current_metrics?.['impressions'] ?? 0,
          clicks:      body.current_metrics?.['clicks']      ?? 0,
          spend:       body.current_metrics?.['spend']       ?? 0,
          sales:       body.current_metrics?.['sales']       ?? 0,
          orders:      body.current_metrics?.['orders']      ?? 0,
          acos:        body.current_metrics?.['acos']        ?? 0,
          roas:        body.current_metrics?.['roas']        ?? 0,
          cpc:         body.current_metrics?.['cpc']         ?? 0,
          ctr:         body.current_metrics?.['ctr']         ?? 0,
          cvr:         body.current_metrics?.['cvr']         ?? 0,
        },
        adjustment: {
          bidChangePercent:    body.adjustment?.['bid_change_percent'],
          budgetChangePercent: body.adjustment?.['budget_change_percent'],
          newBudget:           body.adjustment?.['new_budget'],
        },
      };

      const result = await aiOptimizationService.runSimulation(
        dbName, body.marketplace_id, input, startDate, endDate,
      );

      res.json(result);
    } catch (err) {
      logger.error('ai: runSimulation failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to run simulation' });
    }
  }

  // GET /api/v1/ai/insights
  async getStrategicInsights(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req, res);
      if (!marketplaceId) return;

      const { startDate, endDate } = getDateRange(req);
      const dbName = await resolveDbName(req.user!.id) ?? '';
      if (!dbName) { res.status(404).json({ error: 'User database not found' }); return; }
      const userId = req.user!.id;

      const insights = await aiOptimizationService.getStrategicInsights(
        dbName, userId, marketplaceId, startDate, endDate,
      );

      res.json({ count: insights.length, insights, period: { startDate, endDate } });
    } catch (err) {
      logger.error('ai: getStrategicInsights failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to generate strategic insights' });
    }
  }

  // GET /api/v1/ai/insights/structural
  // Fast, live-Ads-API-only "aha moment" finding for the just-connected onboarding
  // Complete step — unlike getStrategicInsights, this never touches report tables,
  // so it's available within minutes of connecting rather than 1-2h+ later.
  async getStructuralInsight(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req, res);
      if (!marketplaceId) return;

      const dbName = await resolveDbName(req.user!.id) ?? '';
      if (!dbName) { res.status(404).json({ error: 'User database not found' }); return; }

      const insight = await computeStructuralInsight(dbName, marketplaceId);
      res.json(insight);
    } catch (err) {
      logger.error('ai: getStructuralInsight failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to compute structural insight' });
    }
  }

  // GET /api/v1/ai/history
  async getOptimizationHistory(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req, res);
      if (!marketplaceId) return;

      const limit  = Math.min(Number(req.query['limit']  ?? 50), 200);
      const offset = Number(req.query['offset'] ?? 0);
      const dbName = await resolveDbName(req.user!.id) ?? '';
      if (!dbName) { res.status(404).json({ error: 'User database not found' }); return; }

      const { records, total } = await aiOptimizationService.getOptimizationHistory(
        dbName, marketplaceId, limit, offset,
      );

      res.json({ total, count: records.length, records });
    } catch (err) {
      logger.error('ai: getOptimizationHistory failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to retrieve optimization history' });
    }
  }

  // POST /api/v1/ai/recommendations/explain
  async explainRecommendation(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as {
        title?: string;
        description?: string;
        reasoning?: string;
        metrics?: Record<string, number>;
      };

      if (!body.title || !body.description) {
        res.status(400).json({ error: 'title and description are required' });
        return;
      }

      const explanation = await aiOptimizationService.explainRecommendation(
        body.title,
        body.description,
        body.reasoning ?? '',
        body.metrics   ?? {},
      );

      res.json(explanation);
    } catch (err) {
      logger.error('ai: explainRecommendation failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to explain recommendation' });
    }
  }

  // GET /api/v1/ai/trends/:campaignId/:metric
  async predictTrend(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = requireMarketplace(req, res);
      if (!marketplaceId) return;

      const { campaignId, metric } = req.params as { campaignId: string; metric: string };
      const forecastDays = Math.min(Number(req.query['days'] ?? 7), 30);
      const dbName = await resolveDbName(req.user!.id) ?? '';
      if (!dbName) { res.status(404).json({ error: 'User database not found' }); return; }

      const prediction = await aiOptimizationService.predictKpiTrend(
        dbName, marketplaceId, campaignId, metric, forecastDays,
      );

      res.json(prediction);
    } catch (err) {
      logger.error('ai: predictTrend failed', { error: String(err) }, req.correlationId);
      res.status(500).json({ error: 'Failed to predict KPI trend' });
    }
  }
}

export const aiController = new AiController();
