import type { Request, Response } from 'express';
import { advertisingService } from '../services/advertising.service.js';
import type {
  CampaignListQuery, AllCampaignsQuery, PortfolioListQuery, AdGroupListQuery,
  DashboardQuery, CampaignsAnalyticsQuery, CampaignsListQuery,
  MasterRuleInput, RuleListQuery, RuleLogsQuery, ActionLogsQuery,
  RecommendationAlertQuery, CampaignHealthQuery, KpiEvaluationQuery,
} from '../types/advertising.types.js';

export const advertisingController = {

  // GET /api/v1/advertising/get-campaigns
  async getCampaigns(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as CampaignListQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getCampaigns(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Campaigns Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong on get campaigns';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/get-all-campaigns
  async getAllCampaigns(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as AllCampaignsQuery;
      const data = await advertisingService.getAllCampaigns(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong on get all campaigns';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/advertising/get-all-portfolios
  async getPortfolios(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as PortfolioListQuery;
      if (!body.marketplace_id) {
        res.status(400).json({ success: false, message: 'Please provide marketplace id.' });
        return;
      }
      const data = await advertisingService.getPortfolios(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Advertising Portfolio data found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong on get portfolios';
      const status = msg.includes('not found') || msg.includes('not configured') ? 404 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/all-portfolios
  async getAllPortfolios(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.query as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'Please provide marketplace id.' });
        return;
      }
      const data = await advertisingService.getAllPortfolios(req.user!.id, marketplace_id);
      res.status(200).json({ success: true, message: 'Advertising Portfolio data found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong on get all portfolios';
      const status = msg.includes('not found') ? 404 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/ad-group-list
  async getAdGroups(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as AdGroupListQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getAdGroups(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong on get ad groups';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/dashboard/filters
  async getDashboardFilters(req: Request, res: Response): Promise<void> {
    try {
      const staticData = advertisingService.getDashboardFilters();
      const profile_data = await advertisingService.getDashboardProfileData(req.user!.id);
      res.status(200).json({
        success: true,
        message: 'Data Found.',
        data: { ...staticData, profile_data },
      });
    } catch (err) {
      res.status(500).json({ success: false, message: 'Something went wrong on get filter data' });
    }
  },

  // GET /advertising/dashboard/cards
  async getDashboardCards(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getDashboardCards(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/performance-metrics
  async getPerformanceMetrics(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getPerformanceMetrics(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/daily-trend
  async getDailyTrend(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getDailyTrend(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/active-campaigns
  async getActiveCampaigns(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getActiveCampaigns(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/targeting
  async getTargetingData(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getTargetingData(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/top-search-term
  async getTopSearchTerms(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const limit = q.metrics ? Number(q.metrics) : 10;
      const data = await advertisingService.getTopSearchTerms(req.user!.id, q, limit);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/active-keywords
  async getActiveKeywords(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getActiveKeywords(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/campaigns/analytics
  async getCampaignAnalytics(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as CampaignsAnalyticsQuery;
      const data = await advertisingService.getCampaignAnalytics(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/campaigns/list
  async getCampaignsList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as CampaignsListQuery;
      const data = await advertisingService.getCampaignsList(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/campaigns/export
  async exportCampaigns(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as CampaignsListQuery;
      const csv = await advertisingService.exportCampaigns(req.user!.id, q);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="campaigns.csv"');
      res.status(200).send(csv);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 5: Rule Management ───────────────────────────────────────────────

  // GET /api/v1/rule-management/get-create-rule-dd-values
  async getRuleDropDownData(_req: Request, res: Response): Promise<void> {
    try {
      const data = advertisingService.getRuleDropDownData();
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-management/get-rules
  async listRules(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as RuleListQuery;
      const data = await advertisingService.listRules(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-management/get-rule/:id
  async getRule(req: Request, res: Response): Promise<void> {
    try {
      const ruleId = Number(req.params['id']);
      if (!ruleId) { res.status(400).json({ success: false, message: 'Rule id is required' }); return; }
      const data = await advertisingService.getRule(req.user!.id, ruleId);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      const status = msg.includes('not found') ? 404 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/rule-management/create-rule
  async createRule(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as MasterRuleInput;
      if (!body.name || !body.marketplace_id || !body.rule_type) {
        res.status(400).json({ success: false, message: 'name, marketplace_id and rule_type are required' });
        return;
      }
      const data = await advertisingService.createRule(req.user!.id, body);
      res.status(201).json({ success: true, message: 'Rule created successfully.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/rule-management/update-rule/:id
  async updateRule(req: Request, res: Response): Promise<void> {
    try {
      const ruleId = Number(req.params['id']);
      if (!ruleId) { res.status(400).json({ success: false, message: 'Rule id is required' }); return; }
      const data = await advertisingService.updateRule(req.user!.id, ruleId, req.body as Partial<MasterRuleInput>);
      res.status(200).json({ success: true, message: 'Rule updated successfully.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      const status = msg.includes('not found') ? 404 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // DELETE /api/v1/rule-management/master-rule/:id
  async deleteRule(req: Request, res: Response): Promise<void> {
    try {
      const ruleId = Number(req.params['id']);
      if (!ruleId) { res.status(400).json({ success: false, message: 'Rule id is required' }); return; }
      const data = await advertisingService.deleteRule(req.user!.id, ruleId);
      res.status(200).json({ success: true, message: 'Rule deleted successfully.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      const status = msg.includes('not found') ? 404 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/rule-management/update-status-rule/:id
  async updateRuleStatus(req: Request, res: Response): Promise<void> {
    try {
      const ruleId = Number(req.params['id']);
      const { rule_status } = req.body as { rule_status?: string };
      if (!ruleId || !rule_status) {
        res.status(400).json({ success: false, message: 'Rule id and rule_status are required' });
        return;
      }
      const data = await advertisingService.updateRuleStatus(req.user!.id, ruleId, rule_status);
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      const status = msg.includes('not found') ? 404 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-management/get-applied-rule-logs
  async getAppliedRuleLogs(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as RuleLogsQuery;
      const data = await advertisingService.getAppliedRuleLogs(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-management/get-action-logs
  async getActionLogs(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as ActionLogsQuery;
      const data = await advertisingService.getActionLogs(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-management/get-target-list
  async getTargetList(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.query as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getTargetList(req.user!.id, marketplace_id);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 5: Recommendation Alerts ─────────────────────────────────────────

  // GET /api/v1/recommendation-alerts
  async getRecommendationAlerts(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as RecommendationAlertQuery;
      const data = await advertisingService.getRecommendationAlerts(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/recommendation-alerts/product-list
  async getRecommendationProductList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as RecommendationAlertQuery;
      const data = await advertisingService.getRecommendationProductList(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/recommendation-alerts/unread-notification
  async getUnreadAlertCounts(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.query as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getUnreadAlertCounts(req.user!.id, marketplace_id);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/recommendation-alerts/update-unread-notification
  async markAlertsRead(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id, alert_types } = req.body as { marketplace_id?: string; alert_types?: string[] };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.markAlertsRead(req.user!.id, { marketplace_id, alert_types });
      res.status(200).json({ success: true, message: data.message });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 5: Campaign Health & KPI Evaluation ──────────────────────────────

  // GET /api/v1/advertising/campaigns/health
  async getCampaignHealth(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as CampaignHealthQuery;
      const data = await advertisingService.evaluateCampaignHealth(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/campaigns/kpi-evaluation
  async evaluateKpis(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as KpiEvaluationQuery;
      const data = await advertisingService.evaluateKpis(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Something went wrong';
      res.status(500).json({ success: false, message: msg });
    }
  },
};
