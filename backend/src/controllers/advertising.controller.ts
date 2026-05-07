import type { Request, Response } from 'express';
import { advertisingService } from '../services/advertising.service.js';
import type {
  CampaignListQuery, AllCampaignsQuery, PortfolioListQuery, AdGroupListQuery,
  DashboardQuery, CampaignsAnalyticsQuery, CampaignsListQuery,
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
};
