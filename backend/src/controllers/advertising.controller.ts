import type { Request, Response } from 'express';
import { unlink } from 'node:fs/promises';
import { unadvertisedProductsService } from '../services/unadvertised-products.service.js';
import { advertisingService, RuleConflictError } from '../services/advertising.service.js';
import { logger } from '../utils/logger.js';
import { describeError } from '../utils/error-cause.util.js';
import { escapeCsvField } from '../utils/export.util.js';
import type {
  CampaignListQuery, AllCampaignsQuery, PortfolioListQuery, AdGroupListQuery,
  DashboardQuery, CampaignsAnalyticsQuery, CampaignsListQuery,
  MasterRuleInput, RuleListQuery, RuleLogsQuery, ActionLogsQuery,
  RecommendationAlertQuery, CampaignHealthQuery, KpiEvaluationQuery,
  CreateCampaignRequest, UpdateCampaignRequest, BulkCampaignUpdateRequest,
  SbCreativeQuery, UpdateSbCreativeRequest,
  UpdateAdGroupRequest, CampaignPlacementQuery, UpdatePlacementRequest,
  CreateKeywordsRequest, CreateNegativeKeywordsRequest, KeywordBidUpdateRequest,
  NegativeTargetingQuery, DeleteNegativeTargetingRequest,
  KeywordStateUpdateRequest, KeywordTargetingQuery, SearchTermQuery,
  CreateProductTargetsRequest, CreateCategoryTargetsRequest, ProductTargetingQuery,
  PortfolioCampaignsQuery, BidSuggestionsQuery, ProductAnalyticsQuery, ProductAdStateUpdateRequest,
  ProductAdSkuStateUpdateRequest,
  DaypartingQuery,
  KeywordTargetingSuggestionsRequest, ProductTargetingSuggestionsRequest,
  CategoryTargetingSuggestionsRequest, BrandListRequest, AdGroupListRequest,
  CheckProductByAsinRequest, NegativeTargetingBrandRequest, ProductTargetingByAsinRequest,
  TargetingCategoriesRequest, UpdateCampaignFilterRequest,
  CreatePortfolioRequest, UpdatePortfolioRequest,
  ProductReportQuery, DaypartingKeywordQuery, DaypartingActionLogsQuery,
  TargetingKeywordListQuery, TargetingSearchTermQuery, TargetingProductSearchTermQuery, TargetingProductAudienceQuery,
  BudgetRecommendedEventsRequest,
} from '../types/advertising.types.js';
import { clientErrorMessage } from '../utils/client-error.util.js';
import { idList, sendStrategyConflict } from './rule-preset.controller.js';
import { reportDataRangeService } from '../services/report-data-range.service.js';

/**
 * A per-row mutation's answer, honest about Amazon's refusals: nothing accepted -> 422 with
 * Amazon's reason (the page shows it as an error); some refused -> 200 saying how many and
 * why. It used to be a plain 200 "processed", which pages showed as "Updated Successfully".
 */
function sendMutationOutcome(res: Response, data: unknown, what: string, okMessage: string): void {
  const d = (data ?? {}) as { affected_count?: number; failed_count?: number; capped_count?: number; actions?: Array<{ status?: string; error?: string | null }> };
  const failed = Number(d.failed_count ?? 0);
  const done = Number(d.affected_count ?? 0);
  const capped = Number(d.capped_count ?? 0);
  const reason = d.actions?.find((a) => a.status === 'failed')?.error ?? null;
  if (failed && !done) {
    res.status(422).json({ success: false, message: `Amazon did not accept the ${what} change${reason ? `: ${reason}` : '.'}`, data });
    return;
  }
  // A bid above the seller's max bid is sent AT the max (account_max_bids); say so.
  const cappedNote = capped ? ` ${capped === 1 ? 'The bid was' : `${capped} bids were`} set to your max bid instead.` : '';
  res.status(200).json({ success: true, message: (failed ? `${done} updated, ${failed} not updated${reason ? `: ${reason}` : '.'}` : okMessage) + cappedNote, data });
}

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
      const msg = clientErrorMessage(err, 'Something went wrong on get campaigns');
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
      const msg = clientErrorMessage(err, 'Something went wrong on get all campaigns');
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
      res.status(200).json({ success: true, message: 'Advertising Portfolio data found.', ...data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong on get portfolios');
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
      const msg = clientErrorMessage(err, 'Something went wrong on get all portfolios');
      const status = msg.includes('not found') ? 404 : 500;
      // This is one of the first calls every data page makes, so when the tenant DB is
      // unreachable it is the failure the user hits first — worth naming in the log.
      if (status === 500) {
        logger.error(`getAllPortfolios: failed for user ${req.user?.id}`, { error: msg });
      }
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
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong on get ad groups');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/dashboard/filters
  async getDashboardFilters(req: Request, res: Response): Promise<void> {
    try {
      const staticData = advertisingService.getDashboardFilters();
      const profile_data = await advertisingService.getDashboardProfileData(req.user!.id);
      res.status(200).json({ ...staticData, profile_data });
    } catch (err) {
      res.status(500).json({ success: false, message: 'Something went wrong on get filter data' });
    }
  },

  // GET /advertising/dashboard/cards
  async getDashboardCards(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getDashboardCards(req.user!.id, q);
      res.status(200).json(data);
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/performance-metrics
  async getPerformanceMetrics(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getPerformanceMetrics(req.user!.id, q);
      res.status(200).json(data);
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/daily-trend
  async getDailyTrend(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getDailyTrend(req.user!.id, q);
      res.status(200).json({ data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/active-campaigns
  async getActiveCampaigns(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getActiveCampaigns(req.user!.id, q);
      res.status(200).json(data);
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/dashboard/targeting
  async getTargetingData(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DashboardQuery;
      const data = await advertisingService.getTargetingData(req.user!.id, q);
      res.status(200).json(data);
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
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
      const msg = clientErrorMessage(err, 'Something went wrong');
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
      const msg = clientErrorMessage(err, 'Something went wrong');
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
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/campaigns/list
  async getCampaignsList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as CampaignsListQuery;
      const data = await advertisingService.getCampaignsList(req.user!.id, q);
      // Each SP campaign's off-Amazon reach (never breaks the list: failure-safe read).
      const withReach = await advertisingService.withOffAmazonReach(req.user!.id, String((q as unknown as Record<string, unknown>)['marketplace_id'] ?? ''), data as never).catch(() => data);
      res.status(200).json({ success: true, message: 'Data Found.', ...withReach });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /advertising/campaigns/export
  async exportCampaigns(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as CampaignsListQuery;
      const csv = await advertisingService.exportCampaigns(req.user!.id, q);
      if (!csv) {
        res.status(404).json({ success: false, message: 'No campaigns found to export.' });
        return;
      }
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', 'attachment; filename="campaigns.csv"');
      res.status(200).send(csv);
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /targeting/sync
  async triggerTargetingSync(req: Request, res: Response): Promise<void> {
    try {
      await advertisingService.triggerTargetingSync(req.user!.id);
      res.status(202).json({ success: true, message: 'Targeting sync started. Data will update shortly.' });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /advertising/campaigns/sync
  async triggerCampaignSync(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.body as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      await advertisingService.triggerCampaignSync(req.user!.id, marketplace_id);
      res.status(202).json({ success: true, message: 'Campaign sync started. Campaigns will appear shortly.' });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /advertising/orders/sync
  async triggerOrderSync(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.body as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      await advertisingService.triggerOrderSync(req.user!.id, marketplace_id);
      res.status(202).json({ success: true, message: 'Order sync started. Order data will update in ~5 minutes.' });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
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
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-management/get-rules
  async listRules(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as RuleListQuery;
      const data = await advertisingService.listRules(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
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
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/data-range: the first and last day with advertising report data (all
  // marketplaces and per marketplace), so date pickers refuse days outside them. No data = nulls (no limit).
  async getDataRange(req: Request, res: Response): Promise<void> {
    try {
      const data = await reportDataRangeService.forUser(req.user!.id);
      res.status(200).json({ success: true, message: 'OK', data });
    } catch (err) {
      logger.warn(`getDataRange failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(200).json({ success: true, message: 'OK', data: { from: null, by_marketplace: {}, through: null, through_by_marketplace: {} } });
    }
  },

  // GET /api/v1/advertising/unadvertised-products?marketplace_id= — products with stock and no product ad at all
  // (a paused or archived ad, the seller's own or a stock rule's, counts as an ad).
  async getUnadvertisedProducts(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      if (!marketplaceId) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await unadvertisedProductsService.list(req.user!.id, marketplaceId, { scope: 'any' });
      res.status(200).json({ success: true, message: 'OK', data });
    } catch (err) {
      logger.warn(`getUnadvertisedProducts failed: ${err instanceof Error ? err.message : String(err)}`);
      res.status(200).json({ success: true, message: 'OK', data: { count: 0, products: [] } });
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
      const data = await advertisingService.createRule(req.user!.id, body, {
        take_over_campaign_ids: idList((req.body as { take_over_campaign_ids?: unknown }).take_over_campaign_ids),
      });
      logger.info(`createRule: applied for user ${req.user!.id}`, {
        rule_id: data.id, name: body.name, rule_type: body.rule_type, marketplace_id: body.marketplace_id,
      });
      res.status(201).json({ success: true, message: 'Rule created successfully.', data });
    } catch (err) {
      if (sendStrategyConflict(err, res)) return;
      const msg = clientErrorMessage(err, 'Something went wrong');
      const b = req.body as Partial<MasterRuleInput>;
      logger.error(`createRule: failed for user ${req.user!.id}`, {
        name: b?.name, rule_type: b?.rule_type, marketplace_id: b?.marketplace_id, error: msg,
      });
      res.status(err instanceof RuleConflictError ? 409 : 500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/rule-management/update-rule/:id
  async updateRule(req: Request, res: Response): Promise<void> {
    try {
      const ruleId = Number(req.params['id']);
      if (!ruleId) { res.status(400).json({ success: false, message: 'Rule id is required' }); return; }
      const data = await advertisingService.updateRule(req.user!.id, ruleId, req.body as Partial<MasterRuleInput>, {
        take_over_campaign_ids: idList((req.body as { take_over_campaign_ids?: unknown }).take_over_campaign_ids),
      });
      logger.info(`updateRule: applied for user ${req.user!.id}`, { rule_id: ruleId });
      res.status(200).json({ success: true, message: 'Rule updated successfully.', data });
    } catch (err) {
      if (sendStrategyConflict(err, res)) return;
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = err instanceof RuleConflictError ? 409 : msg.includes('not found') ? 404 : 500;
      logger.error(`updateRule: failed for user ${req.user!.id}`, { rule_id: Number(req.params['id']), error: msg });
      res.status(status).json({ success: false, message: msg });
    }
  },

  // DELETE /api/v1/rule-management/master-rule/:id
  async deleteRule(req: Request, res: Response): Promise<void> {
    try {
      const ruleId = Number(req.params['id']);
      if (!ruleId) { res.status(400).json({ success: false, message: 'Rule id is required' }); return; }
      const data = await advertisingService.deleteRule(req.user!.id, ruleId);
      logger.info(`deleteRule: applied for user ${req.user!.id}`, { rule_id: ruleId });
      res.status(200).json({ success: true, message: 'Rule deleted successfully.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : 500;
      logger.error(`deleteRule: failed for user ${req.user!.id}`, { rule_id: Number(req.params['id']), error: msg });
      res.status(status).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/rule-management/:id/add-campaigns
  async addCampaignsToRule(req: Request, res: Response): Promise<void> {
    try {
      const ruleId = Number(req.params['id']);
      const { campaigns, take_over_campaign_ids } = req.body as { campaigns?: Record<string, string>; take_over_campaign_ids?: unknown };
      if (!ruleId || !campaigns || typeof campaigns !== 'object' || Array.isArray(campaigns)) {
        res.status(400).json({ success: false, message: 'Rule id and campaigns object {campaign_id: campaign_name} are required' });
        return;
      }
      const data = await advertisingService.addCampaignsToRule(req.user!.id, ruleId, campaigns, {
        take_over_campaign_ids: idList(take_over_campaign_ids),
      });
      logger.info(`addCampaignsToRule: applied for user ${req.user!.id}`, {
        rule_id: ruleId, campaigns_added: Object.keys(campaigns).length,
      });
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      if (sendStrategyConflict(err, res)) return;
      const msg = clientErrorMessage(err, 'Something went wrong');
      logger.error(`addCampaignsToRule: failed for user ${req.user!.id}`, { rule_id: Number(req.params['id']), error: msg });
      res.status(msg.includes('not found') ? 404 : 500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/rule-management/update-status-rule/:id
  async updateRuleStatus(req: Request, res: Response): Promise<void> {
    try {
      const ruleId = Number(req.params['id']);
      const { rule_status, take_over_campaign_ids } = req.body as { rule_status?: string; take_over_campaign_ids?: unknown };
      if (!ruleId || !rule_status) {
        res.status(400).json({ success: false, message: 'Rule id and rule_status are required' });
        return;
      }
      const data = await advertisingService.updateRuleStatus(req.user!.id, ruleId, rule_status, {
        take_over_campaign_ids: idList(take_over_campaign_ids),
      });
      logger.info(`updateRuleStatus: applied for user ${req.user!.id}`, { rule_id: ruleId, rule_status });
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      if (sendStrategyConflict(err, res)) return;
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : 500;
      logger.error(`updateRuleStatus: failed for user ${req.user!.id}`, { rule_id: Number(req.params['id']), error: msg });
      res.status(status).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/rule-management/run-rule/:id
  async runRule(req: Request, res: Response): Promise<void> {
    try {
      const ruleId = Number(req.params['id']);
      if (!ruleId) {
        res.status(400).json({ success: false, message: 'Rule id is required' });
        return;
      }
      // Default to dry_run; only an explicit 'live' applies real changes.
      const { mode } = req.body as { mode?: string };
      const execMode = mode === 'live' ? 'live' : 'dry_run';
      const data = await advertisingService.runRuleNow(req.user!.id, ruleId, execMode);
      logger.info(`runRule: triggered for user ${req.user!.id}`, { rule_id: ruleId, mode: execMode });
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : 500;
      logger.error(`runRule: failed for user ${req.user!.id}`, { rule_id: Number(req.params['id']), error: msg });
      res.status(status).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-management/get-applied-rule-logs
  async getAppliedRuleLogs(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as RuleLogsQuery;
      const data = await advertisingService.getAppliedRuleLogs(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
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
      const msg = clientErrorMessage(err, 'Something went wrong');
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
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-management/stock-rule-taken?marketplace_id=&except_id=
  async stockRuleTaken(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id, except_id } = req.query as { marketplace_id?: string; except_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.stockRuleTaken(req.user!.id, marketplace_id, Number(except_id) || null);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Could not read your stock rules.');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/rule-management/get-advertised-asins
  async getAdvertisedAsinList(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.query as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getAdvertisedAsinList(req.user!.id, marketplace_id);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 5: Recommendation Alerts ─────────────────────────────────────────

  // GET /api/v1/recommendation-alerts
  async getRecommendationAlerts(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as RecommendationAlertQuery;
      const data = await advertisingService.getRecommendationAlerts(req.user!.id, q);
      res.status(200).json({ status: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ status: false, message: msg });
    }
  },

  // GET /api/v1/recommendation-alerts/product-list
  async getRecommendationProductList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as RecommendationAlertQuery;
      const data = await advertisingService.getRecommendationProductList(req.user!.id, q);
      res.status(200).json({ status: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ status: false, message: msg });
    }
  },

  // GET /api/v1/recommendation-alerts/export
  // Streams CSV in fixed-size batches straight from the DB (via the service's
  // async generator) instead of building the whole file in memory first — safe
  // regardless of how many rows the current alert type/search has.
  async exportRecommendationAlerts(req: Request, res: Response): Promise<void> {
    const q = req.query as unknown as RecommendationAlertQuery;
    const alertType = String(q.type ?? q.alert_type ?? 'alerts');
    const filenameSafe = alertType.replace(/[^a-z0-9_-]/gi, '_');

    let headers: string[] | null = null;
    let wroteAnyRow = false;

    try {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${filenameSafe}_export.csv"`);

      for await (const batch of advertisingService.streamRecommendationAlertsForExport(req.user!.id, q)) {
        if (!batch.length) continue;
        if (!headers) {
          headers = Object.keys(batch[0]);
          res.write(headers.map(escapeCsvField).join(',') + '\r\n');
        }
        for (const record of batch) {
          res.write(headers.map(h => escapeCsvField(record[h])).join(',') + '\r\n');
        }
        wroteAnyRow = true;
      }

      if (!wroteAnyRow) {
        res.write('No data found\r\n');
      }
      res.end();
    } catch (err) {
      // Streaming may already have flushed headers/rows — can't switch to a
      // JSON error response at that point (same principle error.middleware
      // already accounts for), so just end the response.
      if (res.headersSent) {
        logger.warn(`recommendation-alerts export failed mid-stream: ${err instanceof Error ? err.message : err}`);
        // destroy, not end: an ended response is a complete-looking file with rows
        // missing; a reset connection makes the browser report the download as failed.
        res.destroy();
        return;
      }
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ status: false, message: msg });
    }
  },

  // GET /api/v1/recommendation-alerts/unread-notification
  async getUnreadAlertCounts(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.query as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ status: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getUnreadAlertCounts(req.user!.id, marketplace_id);
      res.status(200).json({ status: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ status: false, message: msg });
    }
  },

  // PUT /api/v1/recommendation-alerts/update-unread-notification
  async markAlertsRead(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id, alert_type, alert_types } = req.body as {
        marketplace_id?: string;
        alert_type?: string;
        alert_types?: string[];
      };
      if (!marketplace_id) {
        res.status(400).json({ status: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.markAlertsRead(req.user!.id, { marketplace_id, alert_type, alert_types });
      res.status(200).json({ status: true, message: data.message });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ status: false, message: msg });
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
      const msg = clientErrorMessage(err, 'Something went wrong');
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
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 8: Campaign Mutations ─────────────────────────────────────────────

  // POST /api/v1/advertising/create-campaign
  async createCampaign(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as CreateCampaignRequest;
      if (!body.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.createCampaign(req.user!.id, body);
      const result = data as unknown as Record<string, unknown>;
      let message = 'Campaign created successfully.';
      if (result['status'] === 'partial') {
        const actions = (result['actions'] as Array<{ status: string; entity_type?: string; error?: string }> | undefined) ?? [];
        const failed = actions.find(a => a.status === 'failed');
        const firstError = failed?.error ?? 'unknown error';
        message = `Campaign created, but some items failed to submit to Amazon: ${firstError}`;
        // A Sponsored Brands campaign with no ad is created but cannot serve — it has
        // nothing to render. Say so, rather than leaving "partial success" to be read as
        // "mostly fine".
        if (failed?.entity_type === 'sb_ad') {
          message = `Campaign and ad group were created, but the ad was rejected, so the `
            + `campaign cannot serve until an ad is added: ${firstError}`;
        }
      }
      res.status(201).json({ success: true, message, data });
    } catch (err) {
      console.error('[createCampaign error]', err);
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Sponsored Brands creative ──────────────────────────────────────────────

  // GET /api/v1/advertising/sb-creative?campaign_id=&marketplace_id=
  async getSbCreative(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as SbCreativeQuery;
      if (!q.marketplace_id || !q.campaign_id) {
        res.status(400).json({ success: false, message: 'marketplace_id and campaign_id are required' });
        return;
      }
      const data = await advertisingService.getSbCreative(req.user!.id, q);
      res.status(200).json({ data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/sb-creative
  async updateSbCreative(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as UpdateSbCreativeRequest;
      if (!body.marketplace_id || !body.campaign_id || !body.ad_id) {
        res.status(400).json({ success: false, message: 'marketplace_id, campaign_id and ad_id are required' });
        return;
      }
      const data = await advertisingService.updateSbCreative(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Creative updated successfully.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(400).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/update-campaign
  async updateCampaign(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as UpdateCampaignRequest;
      if (!body.marketplace_id || !body.campaign_id) {
        res.status(400).json({ success: false, message: 'marketplace_id and campaign_id are required' });
        return;
      }
      const data = await advertisingService.updateCampaign(req.user!.id, body);
      const mut = data as any;
      // If Amazon rejected every action, surface the error instead of silently succeeding
      if (mut?.failed_count > 0 && mut?.affected_count === 0) {
        const reason = mut?.actions?.[0]?.error || 'Amazon rejected the update';
        res.status(400).json({ success: false, message: reason, data });
        return;
      }
      res.status(200).json({ success: true, message: 'Campaign updated successfully.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/update-bulk-campaign
  async bulkUpdateCampaigns(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as BulkCampaignUpdateRequest;
      if (!body.marketplace_id || !Array.isArray(body.campaigns)) {
        res.status(400).json({ success: false, message: 'marketplace_id and campaigns[] are required' });
        return;
      }
      const data = await advertisingService.bulkUpdateCampaigns(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Bulk campaign update processed.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 8: Placements ─────────────────────────────────────────────────────

  // GET /api/v1/advertising/campaign-placements
  // With campaign_id  → live Amazon API bidding data (for placement editor)
  // Without campaign_id → paginated report from sp_campaign_placement_report
  async getCampaignPlacements(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as Record<string, unknown>;
      if (!q['marketplace_id']) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }

      if (q['campaign_id']) {
        const data = await advertisingService.getCampaignPlacements(
          req.user!.id,
          q as unknown as CampaignPlacementQuery,
        );
        res.status(200).json({ success: true, message: 'Data Found.', data });
      } else {
        const data = await advertisingService.getPlacementReport(req.user!.id, q);
        res.status(200).json({ success: true, message: 'Data Found.', ...data });
      }
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/update-placement
  async updateCampaignPlacement(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as UpdatePlacementRequest;
      if (!body.marketplace_id || !body.campaign_id || !body.placement) {
        res.status(400).json({ success: false, message: 'marketplace_id, campaign_id and placement are required' });
        return;
      }
      const data = await advertisingService.updateCampaignPlacement(req.user!.id, body);
      const r = data as unknown as { actions?: Array<{ status?: string; error?: string | null; new_value?: { held_at_limit?: boolean; percentage?: number } | null }> };
      // A change Amazon refused is not "updated": say why (422), like the bid edits.
      if (r.actions?.[0]?.status === 'failed') {
        res.status(422).json({ success: false, message: r.actions?.[0]?.error ?? 'Amazon did not take the change.', data });
        return;
      }
      const held = r.actions?.[0]?.new_value?.held_at_limit;
      res.status(200).json({ success: true, message: held ? `Placement set to ${r.actions?.[0]?.new_value?.percentage}%, your account limit.` : 'Placement updated.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      // A percentage out of range is the request's fault, not the server's.
      res.status(/placement adjustment must be/i.test(msg) ? 400 : 500).json({ success: false, message: msg });
    }
  },

  /** GET /advertising/campaigns/off-amazon-reach: whether the setting can be sent to Amazon yet. */
  async offAmazonReachOptions(_req: Request, res: Response): Promise<void> {
    const { offAmazonWritable } = await import('../utils/off-amazon.util.js');
    res.status(200).json({ data: { writable: offAmazonWritable() } });
  },

  /** PUT /advertising/campaigns/off-amazon-reach { marketplace_id, campaign_ids, reach: increase | limit } */
  async setOffAmazonReach(req: Request, res: Response): Promise<void> {
    try {
      const b = (req.body ?? {}) as { marketplace_id?: string; campaign_ids?: string[]; reach?: string };
      if (!b.marketplace_id || !Array.isArray(b.campaign_ids) || !b.reach) {
        res.status(400).json({ success: false, message: 'marketplace_id, campaign_ids and reach are required' });
        return;
      }
      const data = await advertisingService.setOffAmazonReach(req.user!.id, { marketplace_id: b.marketplace_id, campaign_ids: b.campaign_ids, reach: b.reach });
      const done = Number(data.affected_count ?? 0), failed = Number(data.failed_count ?? 0);
      res.status(done ? 200 : 422).json({ success: done > 0, message: `${done} campaign(s) updated${failed ? `, ${failed} refused by Amazon` : ''}.`, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      // Not available yet / bad input: the request's problem, not a server error.
      res.status(/not available yet|Choose increase|Nothing to change|At most/i.test(msg) ? 400 : 500).json({ success: false, message: msg });
    }
  },

  async bulkUpdateCampaignPlacements(req: Request, res: Response): Promise<void> {
    try {
      const body = (req.body ?? {}) as { marketplace_id?: string; updates?: Array<{ campaign_id: string; placement: string; percentage: number }> };
      if (!body.marketplace_id || !Array.isArray(body.updates) || !body.updates.length) {
        res.status(400).json({ success: false, message: 'marketplace_id and updates are required' });
        return;
      }
      const data = await advertisingService.bulkUpdateCampaignPlacements(req.user!.id, { marketplace_id: body.marketplace_id, updates: body.updates });
      const done = Number(data.affected_count ?? 0), failed = Number(data.failed_count ?? 0), held = Number(data.held_count ?? 0);
      const message = `${done} campaign(s) updated${failed ? `, ${failed} refused by Amazon` : ''}${held ? `; ${held} held at your account placement limit` : ''}.`;
      res.status(done ? 200 : 422).json({ success: done > 0, message, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(/placement|Nothing to change|At most/i.test(msg) ? 400 : 500).json({ success: false, message: msg });
    }
  },

  // ── Wave 8: Ad Group ───────────────────────────────────────────────────────

  // PUT /api/v1/advertising/update-ad-group
  async updateAdGroup(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as UpdateAdGroupRequest;
      if (!body.marketplace_id || !body.ad_group_id || !body.campaign_id) {
        res.status(400).json({ success: false, message: 'marketplace_id, campaign_id and ad_group_id are required' });
        return;
      }
      const data = await advertisingService.updateAdGroup(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Ad group updated.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 8: Keyword Targeting ──────────────────────────────────────────────

  // GET /api/v1/advertising/keyword-targeting
  async listKeywordTargeting(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as KeywordTargetingQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.listKeywordTargeting(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/keyword-targeting/search-term
  async getSearchTermData(req: Request, res: Response): Promise<void> {
    try {
      const q = { ...req.query, ...(req.method === 'POST' ? req.body as object : {}) } as unknown as SearchTermQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getSearchTermData(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/keyword-targeting/harvested/export?marketplace_id=&kind=keyword|negative
  async exportHarvestedKeywords(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      if (!marketplaceId) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const kind = String(req.query['kind'] ?? 'keyword');
      const out = await advertisingService.exportHarvestedKeywords(req.user!.id, { marketplace_id: marketplaceId, kind });
      if (!out) {
        // Said in words: the client shows this message instead of saving an empty file.
        res.status(404).json({
          success: false,
          message: kind === 'negative'
            ? 'Bid Bison has not blocked any search terms here in the last 60 days.'
            : 'Bid Bison has not added any keywords here in the last 60 days.',
        });
        return;
      }
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${out.filename}"`);
      // BOM first, so Excel opens a non-English search term as text rather than mojibake.
      res.status(200).send(String.fromCharCode(0xfeff) + out.csv);
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/advertising/keyword-targeting/create-keywords
  async createKeywords(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as CreateKeywordsRequest;
      if (!body.marketplace_id || !Array.isArray(body.keywords)) {
        res.status(400).json({ success: false, message: 'marketplace_id and keywords[] are required' });
        return;
      }
      const data = await advertisingService.createKeywords(req.user!.id, body);
      res.status(201).json({ success: true, message: 'Keywords processed.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/advertising/keyword-targeting/create-negative-keywords
  async createNegativeKeywords(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as CreateNegativeKeywordsRequest;
      if (!body.marketplace_id || !Array.isArray(body.negative_keywords)) {
        res.status(400).json({ success: false, message: 'marketplace_id and negative_keywords[] are required' });
        return;
      }
      const data = await advertisingService.createNegativeKeywords(req.user!.id, body);
      res.status(201).json({ success: true, message: 'Negative keywords processed.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/keyword-targeting/negative-keywords
  async listNegativeTargeting(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as NegativeTargetingQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.listNegativeTargeting(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      // describeError, not err.message: a Drizzle failure's message is only the SQL and its
      // params — identical whether the table was missing, a column unknown or the pool
      // exhausted. The driver code that says which sits in `cause`, and is dropped without this.
      logger.error(`listNegativeTargeting failed userId=${req.user?.id}: ${describeError(err)}`);
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // DELETE /api/v1/advertising/keyword-targeting/negative-keywords
  // Takes ids[] — one id deletes a single row, many delete a selection. There is no
  // separate single-delete endpoint because there is no separate behaviour.
  async deleteNegativeTargeting(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as DeleteNegativeTargetingRequest;
      if (!body?.marketplace_id || !Array.isArray(body.ids) || body.ids.length === 0) {
        res.status(400).json({ success: false, message: 'marketplace_id and a non-empty ids[] are required' });
        return;
      }
      const data = await advertisingService.deleteNegativeTargeting(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Negative targeting processed.', data });
    } catch (err) {
      // Logged with the id set: a delete that 500s leaves the user unsure whether anything
      // reached Amazon, and the ids are what make that answerable from the log alone.
      logger.error(
        `deleteNegativeTargeting failed userId=${req.user?.id} ` +
        `marketplace=${(req.body as DeleteNegativeTargetingRequest)?.marketplace_id} ` +
        `ids=${JSON.stringify((req.body as DeleteNegativeTargetingRequest)?.ids)}: ${describeError(err)}`,
      );
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/advertising/keyword-targeting/negative-keywords/sync
  async syncNegativeTargeting(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as { marketplace_id: string };
      if (!body?.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.syncNegativeTargeting(req.user!.id, body);
      res.status(200).json({
        success: true,
        message: 'Refresh started. Your negatives will update shortly.',
        data,
      });
    } catch (err) {
      logger.error(`syncNegativeTargeting failed userId=${req.user?.id}: ${describeError(err)}`);
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/keyword-targeting/update-bid
  async updateKeywordBids(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as KeywordBidUpdateRequest;
      if (!body.marketplace_id || !Array.isArray(body.updates)) {
        res.status(400).json({ success: false, message: 'marketplace_id and updates[] are required' });
        return;
      }
      const data = await advertisingService.updateKeywordBids(req.user!.id, body);
      sendMutationOutcome(res, data, 'bid', 'Keyword bids processed.');
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/keyword-targeting/update-state
  async updateKeywordStates(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as KeywordStateUpdateRequest;
      if (!body.marketplace_id || !Array.isArray(body.updates)) {
        res.status(400).json({ success: false, message: 'marketplace_id and updates[] are required' });
        return;
      }
      const data = await advertisingService.updateKeywordStates(req.user!.id, body);
      sendMutationOutcome(res, data, 'status', 'Keyword states processed.');
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/advertising/keyword-targeting/sync-bids
  async backfillKeywordBids(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as { marketplace_id: string };
      if (!body.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.backfillKeywordBids(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Bid sync started. Keyword bids will update shortly.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 8: Product & Category Targeting ───────────────────────────────────

  // GET /api/v1/advertising/product-targeting
  async listProductTargeting(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as ProductTargetingQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.listProductTargetingData(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/advertising/product-targeting
  async createProductTargets(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as CreateProductTargetsRequest;
      if (!body.marketplace_id || !Array.isArray(body.targets)) {
        res.status(400).json({ success: false, message: 'marketplace_id and targets[] are required' });
        return;
      }
      const data = await advertisingService.createProductTargets(req.user!.id, body);
      res.status(201).json({ success: true, message: 'Product targets processed.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/advertising/category-targeting
  async createCategoryTargets(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as CreateCategoryTargetsRequest;
      if (!body.marketplace_id || !Array.isArray(body.targets)) {
        res.status(400).json({ success: false, message: 'marketplace_id and targets[] are required' });
        return;
      }
      const data = await advertisingService.createCategoryTargets(req.user!.id, body);
      res.status(201).json({ success: true, message: 'Category targets processed.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 8: Portfolio Campaigns ────────────────────────────────────────────

  // GET /api/v1/advertising/portfolio-campaigns
  async getPortfolioCampaigns(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as PortfolioCampaignsQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getPortfolioCampaigns(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 8: Bid Suggestions ────────────────────────────────────────────────

  // GET /api/v1/advertising/bid-suggestions
  async getBidSuggestions(req: Request, res: Response): Promise<void> {
    try {
      const q = { ...req.query, ...(req.method === 'POST' ? req.body as object : {}) } as unknown as BidSuggestionsQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getBidSuggestions(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 8: Product Analytics ──────────────────────────────────────────────

  // GET /api/v1/advertising/product-analytics/list
  async getProductList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as ProductAnalyticsQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getProductList(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/product-analytics/ads
  async getProductAds(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as ProductAnalyticsQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.getProductAds(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/product-ads/:id/status
  async updateProductAdState(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as ProductAdStateUpdateRequest;
      const state = String(body?.state ?? '').trim().toUpperCase();
      if (!body?.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      if (state !== 'ENABLED' && state !== 'PAUSED') {
        res.status(400).json({ success: false, message: "state must be 'ENABLED' or 'PAUSED'" });
        return;
      }
      const data = await advertisingService.updateProductAdState(
        req.user!.id, String(req.params['id'] ?? ''), { ...body, state },
      );
      res.status(200).json({
        success: true,
        message: `Product ${state === 'PAUSED' ? 'paused' : 'enabled'} on Amazon.`,
        data,
      });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // GET /api/v1/advertising/product-ads/sku-scope
  async getSkuAdScope(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id, asin } = req.query as { marketplace_id?: string; asin?: string };
      if (!marketplace_id || !asin) {
        res.status(400).json({ success: false, message: 'marketplace_id and asin are required' });
        return;
      }
      const data = await advertisingService.getSkuAdScope(req.user!.id, marketplace_id, asin);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/product-ads/sku-status
  async updateSkuAdStates(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as ProductAdSkuStateUpdateRequest;
      const state = String(body?.state ?? '').trim().toUpperCase();
      if (!body?.marketplace_id || !body?.asin) {
        res.status(400).json({ success: false, message: 'marketplace_id and asin are required' });
        return;
      }
      if (state !== 'ENABLED' && state !== 'PAUSED') {
        res.status(400).json({ success: false, message: "state must be 'ENABLED' or 'PAUSED'" });
        return;
      }
      const data = await advertisingService.updateSkuAdStates(req.user!.id, { ...body, state });
      // The counts carry the whole story, so the message states them rather than a bare
      // "done": "paused 88, left 2 alone" is what the user needs to trust the action.
      const verb = state === 'PAUSED' ? 'paused' : 'enabled';
      const parts = [`${data.applied} ad${data.applied === 1 ? '' : 's'} ${verb} on Amazon`];
      if (data.skipped) parts.push(`${data.skipped} left unchanged`);
      if (data.failed) parts.push(`${data.failed} rejected by Amazon`);
      res.status(200).json({ success: true, message: `${parts.join(', ')}.`, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // ── Wave 8: Day-Parting ────────────────────────────────────────────────────

  // GET /api/v1/advertising/day-parting
  async listDayparting(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DaypartingQuery;
      if (!q.marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.listDayparting(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/advertising/day-parting
  async createDayparting(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as Record<string, unknown>;
      if (!body['marketplace_id']) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.createDayparting(req.user!.id, body);
      res.status(201).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/day-parting/:id
  async updateDayparting(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      if (!id) { res.status(400).json({ success: false, message: 'id is required' }); return; }
      const data = await advertisingService.updateDayparting(req.user!.id, id, req.body as Record<string, unknown>);
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : msg.includes('managed by Autopilot') ? 409 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // PUT /api/v1/advertising/day-parting/:id/toggle
  async toggleDayparting(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      const { status } = req.body as { status?: string | number };
      // `!status` would reject the perfectly valid "switch it off" values 0 and '0', making
      // this endpoint able to activate a schedule but never deactivate one.
      if (!id || status === undefined || status === null || status === '') {
        res.status(400).json({ success: false, message: 'id and status are required' });
        return;
      }
      const data = await advertisingService.toggleDaypartingStatus(req.user!.id, id, status);
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // DELETE /api/v1/advertising/day-parting/:id
  async deleteDayparting(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      if (!id) { res.status(400).json({ success: false, message: 'id is required' }); return; }
      const data = await advertisingService.deleteDayparting(req.user!.id, id);
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      const status = msg.includes('not found') ? 404 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // ── Wave 9: Campaign Creation Helpers ──────────────────────────────────────

  async getKeywordTargetingSuggestions(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as KeywordTargetingSuggestionsRequest;
      if (!body.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getKeywordTargetingSuggestions(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getProductTargetingSuggestions(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as ProductTargetingSuggestionsRequest;
      if (!body.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getProductTargetingSuggestions(req.user!.id, body);
      // The SP wizard reads `records` / `pagination` from the top of the body.
      res.status(200).json({ success: true, message: 'Data Found.', ...data, data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getCategoryTargetingSuggestions(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as CategoryTargetingSuggestionsRequest;
      if (!body.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getCategoryTargetingSuggestions(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getBrandsListForCampaign(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as BrandListRequest;
      if (!q.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getBrandsListForCampaign(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getNewCampaignProductList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as Record<string, string>;
      if (!q['marketplace_id']) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getNewCampaignProductList(req.user!.id, {
        marketplace_id: q['marketplace_id'],
        page: q['page'],
        'per-page': q['per-page'],
        search_key: q['search_key'],
      });
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  // GET /advertising/new-campaign-creation/targeting-list?marketplace_id=&ad_type=SD|TV&asins=A,B
  async getNewCampaignTargetingList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as Record<string, string>;
      if (!q['marketplace_id']) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getNewCampaignTargetingList(req.user!.id, { marketplace_id: q['marketplace_id'], ad_type: q['ad_type'], asins: q['asins'], tactic: q['tactic'] });
      res.status(200).json({ success: true, message: 'Data Found.', ...data, pagination: { totalCount: data.records.length, page: 1, page_size: data.records.length, page_count: 1 } });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  // POST /advertising/st/video (multipart: video, marketplace_id, asins). The checks run in the
  // app first; a video Amazon would refuse never reaches Amazon.
  async uploadStVideo(req: Request, res: Response): Promise<void> {
    const file = (req as Request & { file?: { path: string; size: number; originalname: string } }).file;
    try {
      const b = (req.body ?? {}) as Record<string, string>;
      if (!file) { res.status(400).json({ success: false, message: 'Choose an MP4 video to upload.' }); return; }
      if (!b['marketplace_id']) {
        // multer has already written the upload (up to 500 MB) to disk; only the service
        // removes it, so delete it here when the request stops before reaching the service.
        await unlink(file.path).catch(() => undefined);
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.uploadStVideo(req.user!.id, {
        marketplace_id: b['marketplace_id'], filePath: file.path, size: file.size, originalName: file.originalname,
        asins: String(b['asins'] ?? '').split(',').map((a) => a.trim()).filter(Boolean),
      });
      res.status(data.accepted ? 200 : 422).json({
        success: data.accepted, message: data.accepted ? 'Video uploaded to Amazon.' : (data.errors[0] ?? 'The video does not meet the Amazon video rules.'), data,
      });
    } catch (err) {
      logger.warn(`[uploadStVideo] ${err instanceof Error ? err.message : String(err)}`);
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'The video could not be uploaded.') });
    }
  },

  async getAdGroupListForCreation(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as AdGroupListRequest;
      if (!body.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getAdGroupListForCreation(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async checkProductByAsin(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as CheckProductByAsinRequest;
      if (!body.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.checkProductByAsin(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getNegativeTargetingBrandSuggestions(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as NegativeTargetingBrandRequest;
      if (!body.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getNegativeTargetingBrandSuggestionsForCampaign(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getNegativeTargetingBrandSearch(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as NegativeTargetingBrandRequest;
      if (!q.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getNegativeTargetingBrandSearchForCampaign(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async checkProductTargetingByAsin(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as ProductTargetingByAsinRequest;
      if (!body.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.checkProductTargetingByAsin(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getTargetingCategoriesList(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as TargetingCategoriesRequest;
      if (!body.marketplace_id) { res.status(400).json({ success: false, message: 'marketplace_id is required' }); return; }
      const data = await advertisingService.getTargetingCategoriesListForCampaign(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async updateCampaignFilter(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as UpdateCampaignFilterRequest;
      if (!body.campaign_filter || typeof body.campaign_filter !== 'object') {
        res.status(400).json({ success: false, message: 'campaign_filter object is required' }); return;
      }
      const data = await advertisingService.updateUserCampaignFilter(req.user!.id, body);
      res.status(200).json({ success: true, message: data.message });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  // ── Wave 9: Portfolio Management ────────────────────────────────────────────

  async createPortfolio(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as CreatePortfolioRequest;
      if (!body.marketplace_id || !body.name) {
        res.status(400).json({ success: false, message: 'marketplace_id and name are required' }); return;
      }
      const data = await advertisingService.createPortfolio(req.user!.id, body);
      res.status(201).json({ success: true, message: 'Portfolio created.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async updatePortfolio(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as UpdatePortfolioRequest;
      if (!body.marketplace_id || !body.portfolio_id) {
        res.status(400).json({ success: false, message: 'marketplace_id and portfolio_id are required' }); return;
      }
      const data = await advertisingService.updatePortfolio(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Portfolio updated.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  // ── Wave 9: Budget Recommended Events ──────────────────────────────────────

  async getBudgetRecommendedEvents(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as BudgetRecommendedEventsRequest;
      if (!body.marketplace_id || !body.campaign_id) {
        res.status(400).json({ success: false, message: 'marketplace_id and campaign_id are required' }); return;
      }
      const data = await advertisingService.getBudgetRecommendedEvents(req.user!.id, body);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  // ── Wave 9: Report ──────────────────────────────────────────────────────────

  async getProductReportList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as ProductReportQuery;
      const data = await advertisingService.getProductReportList(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getAdvertisementReportType(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = (req.query['marketplace_id'] as string) ?? '';
      const data = advertisingService.getAdvertisementReportTypes(marketplaceId);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  // ── Wave 9: Targeting module ──────────────────────────────────────────────

  async getTargetingKeywordList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as TargetingKeywordListQuery;
      const data = await advertisingService.getTargetingKeywordList(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data, keyword_sum_data: data.sum_of_column_data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getTargetingSearchTermList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as TargetingSearchTermQuery;
      const data = await advertisingService.getTargetingSearchTermList(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getTargetingProductSearchTermList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as TargetingProductSearchTermQuery;
      const data = await advertisingService.getTargetingProductSearchTermList(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getTargetingProductAudienceList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as TargetingProductAudienceQuery;
      const data = await advertisingService.getTargetingProductAudienceList(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  // ── Wave 9: Day-Parting Legacy ────────────────────────────────────────────

  async getDaypartingConfigurationById(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      if (!id) { res.status(400).json({ success: false, message: 'id is required' }); return; }
      const data = await advertisingService.getDaypartingConfigurationById(req.user!.id, id);
      res.status(200).json({ success: true, message: 'Data Found.', ...data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getDaypartingKeywordListLegacy(req: Request, res: Response): Promise<void> {
    try {
      // Support both GET (query string) and POST (body) — POST avoids URL-length limits with hundreds of campaign IDs
      const raw = { ...req.query, ...(req.body ?? {}) } as Record<string, unknown>;
      const toStr = (v: unknown): string | undefined =>
        v === undefined || v === null ? undefined
        : Array.isArray(v) ? JSON.stringify(v)
        : String(v);
      const q: DaypartingKeywordQuery = {
        marketplace_id: toStr(raw['marketplace_id']),
        campaign_type:  toStr(raw['campaign_type']),
        campaign_ids:   toStr(raw['campaign_ids']),
        ad_group_ids:   toStr(raw['ad_group_ids']),
        keyword_type:   toStr(raw['keyword_type']),
        type:           toStr(raw['type']),
        keyword:        toStr(raw['keyword']),
        search:         toStr(raw['search']),
      };
      const data = await advertisingService.getDaypartingKeywordListLegacy(req.user!.id, q);
      res.status(200).json(data);
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async getDaypartingActionLogsList(req: Request, res: Response): Promise<void> {
    try {
      const q = req.query as unknown as DaypartingActionLogsQuery;
      const data = await advertisingService.getDaypartingActionLogsList(req.user!.id, q);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  // ── Wave 10: File uploads ──────────────────────────────────────────────────

  async checkProductByFile(req: Request, res: Response): Promise<void> {
    try {
      if (!req.file) {
        res.status(400).json({ success: false, message: 'file is required' });
        return;
      }
      const { marketplace_id } = req.body as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const data = await advertisingService.checkProductByFile(req.user!.id, marketplace_id, req.file.buffer);
      res.status(200).json({ success: true, message: 'Data Found.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  async createStoresAssets(req: Request, res: Response): Promise<void> {
    try {
      if (!req.file) {
        res.status(400).json({ success: false, message: 'asset file is required' });
        return;
      }
      const { marketplace_id, brand_entity_id, media_type } = req.body as {
        marketplace_id?: string;
        brand_entity_id?: string;
        media_type?: string;
      };
      if (!marketplace_id || !brand_entity_id) {
        res.status(400).json({ success: false, message: 'marketplace_id and brand_entity_id are required' });
        return;
      }
      const data = await advertisingService.createStoresAssets(
        req.user!.id,
        marketplace_id,
        brand_entity_id,
        media_type ?? null,
        req.file.buffer,
        req.file.originalname,
      );
      res.status(200).json({ success: true, message: 'Asset uploaded.', data });
    } catch (err) {
      res.status(500).json({ success: false, message: clientErrorMessage(err, 'Something went wrong') });
    }
  },

  // POST /api/v1/advertising/sync-product-images
  async syncProductImages(req: Request, res: Response): Promise<void> {
    try {
      const { marketplace_id } = req.body as { marketplace_id?: string };
      if (!marketplace_id) {
        res.status(400).json({ success: false, message: 'marketplace_id is required' });
        return;
      }
      const result = await advertisingService.syncProductImages(req.user!.id, marketplace_id);
      res.status(200).json({ success: true, message: 'Product images synced.', ...result });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      res.status(500).json({ success: false, message: msg });
    }
  },
};
