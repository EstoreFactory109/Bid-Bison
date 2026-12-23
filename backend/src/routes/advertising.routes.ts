import { esfDataThroughMiddleware } from '../middleware/esf-data-through.middleware.js';
import { Router } from "express";
import { authMiddleware } from "../middleware/auth.middleware.js";
import { adminMiddleware } from "../middleware/admin.middleware.js";
import { advertisingController } from "../controllers/advertising.controller.js";
import { upload, videoUpload } from "../utils/upload.util.js";
import { exportLimiter } from "../middleware/rate-limit.middleware.js";

const router = Router();

// Campaign endpoints
router.get("/advertising/get-campaigns", authMiddleware, (req, res) =>
  advertisingController.getCampaigns(req, res),
);
router.get("/advertising/get-all-campaigns", authMiddleware, (req, res) =>
  advertisingController.getAllCampaigns(req, res),
);

// Portfolio endpoints
router.post("/advertising/get-all-portfolios", authMiddleware, (req, res) =>
  advertisingController.getPortfolios(req, res),
);
router.get("/advertising/all-portfolios", authMiddleware, (req, res) =>
  advertisingController.getAllPortfolios(req, res),
);

// Ad group endpoint
router.get("/advertising/ad-group-list", authMiddleware, (req, res) =>
  advertisingController.getAdGroups(req, res),
);

// Dashboard filter endpoint
router.get("/advertising/dashboard/filters", authMiddleware, (req, res) =>
  advertisingController.getDashboardFilters(req, res),
);

// Dashboard analytics endpoints
router.get("/advertising/dashboard/cards", authMiddleware, esfDataThroughMiddleware, (req, res) =>
  advertisingController.getDashboardCards(req, res),
);
router.get(
  "/advertising/dashboard/performance-metrics",
  authMiddleware, esfDataThroughMiddleware,
  (req, res) => advertisingController.getPerformanceMetrics(req, res),
);
router.get("/advertising/dashboard/daily-trend", authMiddleware, esfDataThroughMiddleware, (req, res) =>
  advertisingController.getDailyTrend(req, res),
);
router.get(
  "/advertising/dashboard/active-campaigns",
  authMiddleware, esfDataThroughMiddleware,
  (req, res) => advertisingController.getActiveCampaigns(req, res),
);
router.get("/advertising/dashboard/targeting", authMiddleware, esfDataThroughMiddleware, (req, res) =>
  advertisingController.getTargetingData(req, res),
);
router.get(
  "/advertising/dashboard/top-search-term",
  authMiddleware, esfDataThroughMiddleware,
  (req, res) => advertisingController.getTopSearchTerms(req, res),
);
router.get(
  "/advertising/dashboard/active-keywords",
  authMiddleware, esfDataThroughMiddleware,
  (req, res) => advertisingController.getActiveKeywords(req, res),
);

// Campaign analytics endpoints
router.get("/advertising/campaigns/analytics", authMiddleware, (req, res) =>
  advertisingController.getCampaignAnalytics(req, res),
);
router.get("/advertising/campaigns/list", authMiddleware, (req, res) =>
  advertisingController.getCampaignsList(req, res),
);
// Legacy alias used by campaign-list UI
router.get("/advertising/get-all-campaigns-list", authMiddleware, (req, res) =>
  advertisingController.getCampaignsList(req, res),
);
router.get("/advertising/campaigns/export", authMiddleware, (req, res) =>
  advertisingController.exportCampaigns(req, res),
);
router.post("/advertising/campaigns/sync", authMiddleware, (req, res) =>
  advertisingController.triggerCampaignSync(req, res),
);
router.post("/advertising/orders/sync", authMiddleware, (req, res) =>
  advertisingController.triggerOrderSync(req, res),
);

// Campaign health & KPI evaluation
router.get("/advertising/campaigns/health", authMiddleware, (req, res) =>
  advertisingController.getCampaignHealth(req, res),
);
router.get(
  "/advertising/campaigns/kpi-evaluation",
  authMiddleware,
  (req, res) => advertisingController.evaluateKpis(req, res),
);

// ── Wave 8: Campaign Mutations ─────────────────────────────────────────────
router.post("/advertising/create-campaign", authMiddleware, (req, res) =>
  advertisingController.createCampaign(req, res),
);
router.put("/advertising/update-campaign", authMiddleware, (req, res) =>
  advertisingController.updateCampaign(req, res),
);

// ── Sponsored Brands creative (headline / logo / products / landing page) ──
router.get("/advertising/sb-creative", authMiddleware, (req, res) =>
  advertisingController.getSbCreative(req, res),
);
router.put("/advertising/sb-creative", authMiddleware, (req, res) =>
  advertisingController.updateSbCreative(req, res),
);
router.put("/advertising/update-bulk-campaign", authMiddleware, (req, res) =>
  advertisingController.bulkUpdateCampaigns(req, res),
);

// ── Wave 8: Placements ─────────────────────────────────────────────────────
router.get("/advertising/campaign-placements", authMiddleware, (req, res) =>
  advertisingController.getCampaignPlacements(req, res),
);
router.put("/advertising/update-placement", authMiddleware, (req, res) =>
  advertisingController.updateCampaignPlacement(req, res),
);
// SP "Adjust reach on and off Amazon", one or many campaigns.
router.get("/advertising/campaigns/off-amazon-reach", authMiddleware, (req, res) =>
  advertisingController.offAmazonReachOptions(req, res),
);
router.put("/advertising/campaigns/off-amazon-reach", authMiddleware, (req, res) =>
  advertisingController.setOffAmazonReach(req, res),
);
// Several campaigns' placement adjustments in one go (Placement page, bulk).
router.put("/advertising/update-placements-bulk", authMiddleware, (req, res) =>
  advertisingController.bulkUpdateCampaignPlacements(req, res),
);

// ── Wave 8: Ad Group ───────────────────────────────────────────────────────
router.put("/advertising/update-ad-group", authMiddleware, (req, res) =>
  advertisingController.updateAdGroup(req, res),
);

// ── Wave 8: Keyword Targeting ──────────────────────────────────────────────
router.get("/advertising/keyword-targeting", authMiddleware, (req, res) =>
  advertisingController.listKeywordTargeting(req, res),
);
router.get("/advertising/keyword-targeting/search-term", authMiddleware, (req, res) =>
  advertisingController.getSearchTermData(req, res),
);
// Download of what Bid Bison harvested or blocked. Rate-limited like every other export.
router.get("/advertising/keyword-targeting/harvested/export", exportLimiter, authMiddleware, (req, res) =>
  advertisingController.exportHarvestedKeywords(req, res),
);
router.post("/advertising/keyword-targeting/create-keywords", authMiddleware, (req, res) =>
  advertisingController.createKeywords(req, res),
);
router.post("/advertising/keyword-targeting/create-negative-keywords", authMiddleware, (req, res) =>
  advertisingController.createNegativeKeywords(req, res),
);
// Manage existing negatives. Registered before the generic keyword-targeting routes below
// purely for readability — none of these collide, as every path segment here is a literal.
router.get("/advertising/keyword-targeting/negative-keywords", authMiddleware, (req, res) =>
  advertisingController.listNegativeTargeting(req, res),
);
router.delete("/advertising/keyword-targeting/negative-keywords", authMiddleware, (req, res) =>
  advertisingController.deleteNegativeTargeting(req, res),
);
router.post("/advertising/keyword-targeting/negative-keywords/sync", authMiddleware, (req, res) =>
  advertisingController.syncNegativeTargeting(req, res),
);
router.put("/advertising/keyword-targeting/update-bid", authMiddleware, (req, res) =>
  advertisingController.updateKeywordBids(req, res),
);
router.put("/advertising/keyword-targeting/update-state", authMiddleware, (req, res) =>
  advertisingController.updateKeywordStates(req, res),
);
router.post("/advertising/keyword-targeting/sync-bids", authMiddleware, (req, res) =>
  advertisingController.backfillKeywordBids(req, res),
);

// ── Wave 8: Product & Category Targeting ───────────────────────────────────
router.get("/advertising/product-targeting", authMiddleware, (req, res) =>
  advertisingController.listProductTargeting(req, res),
);
router.post("/advertising/product-targeting", authMiddleware, (req, res) =>
  advertisingController.createProductTargets(req, res),
);
router.post("/advertising/category-targeting", authMiddleware, (req, res) =>
  advertisingController.createCategoryTargets(req, res),
);

// ── Wave 8: Portfolio Campaigns ────────────────────────────────────────────
router.get("/advertising/portfolio-campaigns", authMiddleware, (req, res) =>
  advertisingController.getPortfolioCampaigns(req, res),
);

// ── Wave 8: Bid Suggestions ────────────────────────────────────────────────
router.get("/advertising/bid-suggestions", authMiddleware, (req, res) =>
  advertisingController.getBidSuggestions(req, res),
);

// ── Wave 8: Product Analytics ──────────────────────────────────────────────
router.get("/advertising/product-analytics/list", authMiddleware, (req, res) =>
  advertisingController.getProductList(req, res),
);
router.get("/advertising/product-analytics/ads", authMiddleware, (req, res) =>
  advertisingController.getProductAds(req, res),
);
// How far a whole-SKU pause reaches — read by the confirmation before it is shown.
// Registered BEFORE the `:id` route so "sku-scope" is not read as a product-ad id.
router.get("/advertising/product-ads/sku-scope", authMiddleware, (req, res) =>
  advertisingController.getSkuAdScope(req, res),
);
// Pause/enable every product ad for one ASIN in this marketplace.
router.put("/advertising/product-ads/sku-status", authMiddleware, (req, res) =>
  advertisingController.updateSkuAdStates(req, res),
);
// Pause/enable a single advertised product. `:id` is Amazon's product-ad id, which is
// the narrowest thing that can be paused — see advertisingService.updateProductAdState.
router.put("/advertising/product-ads/:id/status", authMiddleware, (req, res) =>
  advertisingController.updateProductAdState(req, res),
);
router.post("/advertising/sync-product-images", authMiddleware, (req, res) =>
  advertisingController.syncProductImages(req, res),
);

// ── Wave 8: Day-Parting ────────────────────────────────────────────────────
router.get("/advertising/day-parting", authMiddleware, (req, res) =>
  advertisingController.listDayparting(req, res),
);
router.post("/advertising/day-parting", authMiddleware, (req, res) =>
  advertisingController.createDayparting(req, res),
);
router.put("/advertising/day-parting/:id", authMiddleware, (req, res) =>
  advertisingController.updateDayparting(req, res),
);
router.put("/advertising/day-parting/:id/toggle", authMiddleware, (req, res) =>
  advertisingController.toggleDayparting(req, res),
);
router.delete("/advertising/day-parting/:id", authMiddleware, (req, res) =>
  advertisingController.deleteDayparting(req, res),
);

// ── Wave 9: Campaign Creation Helpers ─────────────────────────────────────────
router.get("/advertising/new-campaign-creation/product-list", authMiddleware, (req, res) =>
  advertisingController.getNewCampaignProductList(req, res),
);
router.get("/advertising/new-campaign-creation/targeting-list", authMiddleware, (req, res) =>
  advertisingController.getNewCampaignTargetingList(req, res),
);
router.post("/advertising/new-campaign-creation/keyword-targeting-suggestions", authMiddleware, (req, res) =>
  advertisingController.getKeywordTargetingSuggestions(req, res),
);
router.post("/advertising/new-campaign-creation/product-targeting-suggestions", authMiddleware, (req, res) =>
  advertisingController.getProductTargetingSuggestions(req, res),
);
router.post("/advertising/new-campaign-creation/category-targeting-suggestions", authMiddleware, (req, res) =>
  advertisingController.getCategoryTargetingSuggestions(req, res),
);
router.get("/advertising/new-campaign-creation/brands-list", authMiddleware, (req, res) =>
  advertisingController.getBrandsListForCampaign(req, res),
);
router.post("/advertising/new-campaign-creation/ad-group-list", authMiddleware, (req, res) =>
  advertisingController.getAdGroupListForCreation(req, res),
);
router.post("/advertising/new-campaign-creation/check-product-by-asin", authMiddleware, (req, res) =>
  advertisingController.checkProductByAsin(req, res),
);
router.post("/advertising/new-campaign-creation/negative-targeting-brand-suggestions", authMiddleware, (req, res) =>
  advertisingController.getNegativeTargetingBrandSuggestions(req, res),
);
router.get("/advertising/new-campaign-creation/negative-targeting-brand-search", authMiddleware, (req, res) =>
  advertisingController.getNegativeTargetingBrandSearch(req, res),
);
router.post("/advertising/new-campaign-creation/check-product-targeting-by-asin", authMiddleware, (req, res) =>
  advertisingController.checkProductTargetingByAsin(req, res),
);
router.post("/advertising/new-campaign-creation/targeting-categories-list", authMiddleware, (req, res) =>
  advertisingController.getTargetingCategoriesList(req, res),
);
router.post("/advertising/new-campaign-creation/update-campaign-filter", authMiddleware, (req, res) =>
  advertisingController.updateCampaignFilter(req, res),
);

// ── Wave 9: Portfolio Management ──────────────────────────────────────────────
router.post("/advertising/create-portfolio", authMiddleware, (req, res) =>
  advertisingController.createPortfolio(req, res),
);
router.put("/advertising/update-portfolio", authMiddleware, (req, res) =>
  advertisingController.updatePortfolio(req, res),
);

// ── Wave 10: File uploads ──────────────────────────────────────────────────────
// Sponsored TV video: on disk, MP4 only, up to Amazon's 500MB.
router.post("/advertising/st/video", authMiddleware, (req, res, next) =>
  videoUpload.single("video")(req, res, (err: unknown) => {
    if (!err) return next();
    const tooBig = (err as { code?: string })?.code === "LIMIT_FILE_SIZE";
    res.status(tooBig ? 413 : 400).json({ success: false, message: tooBig ? "The video is larger than 500 MB, the most Amazon accepts." : (err as Error).message });
  }), (req, res) => advertisingController.uploadStVideo(req, res),
);
router.post("/advertising/check-product-by-file", authMiddleware, upload.single("file"), (req, res) =>
  advertisingController.checkProductByFile(req, res),
);
router.post("/advertising/create-stores-assets", authMiddleware, upload.single("asset"), (req, res) =>
  advertisingController.createStoresAssets(req, res),
);

// ── Legacy POST aliases — client historically sent POST for these GET endpoints ─
// These allow the old POST calls from React while keeping the GET routes intact.
router.post("/advertising/keyword-targeting/search-term", authMiddleware, (req, res) =>
  advertisingController.getSearchTermData(req, res),
);
router.post("/advertising/bid-suggestions", authMiddleware, (req, res) =>
  advertisingController.getBidSuggestions(req, res),
);

// ── Legacy URL aliases — client uses short paths missing /new-campaign-creation/ prefix ─
router.post("/advertising/get-negative-targeting-brand-suggestions", authMiddleware, (req, res) =>
  advertisingController.getNegativeTargetingBrandSuggestions(req, res),
);
router.get("/advertising/get-negative-targeting-brand-search", authMiddleware, (req, res) =>
  advertisingController.getNegativeTargetingBrandSearch(req, res),
);
router.post("/advertising/get-product-targeting-suggestions", authMiddleware, (req, res) =>
  advertisingController.getProductTargetingSuggestions(req, res),
);
router.post("/advertising/get-categories-targeting-suggestions", authMiddleware, (req, res) =>
  advertisingController.getCategoryTargetingSuggestions(req, res),
);
// First day with report data (date pickers block days before it).
router.get("/advertising/data-range", authMiddleware, (req, res) =>
  advertisingController.getDataRange(req, res),
);
// Products with stock and no running campaign (the "not advertised" popup).
router.get("/advertising/unadvertised-products", authMiddleware, (req, res) =>
  advertisingController.getUnadvertisedProducts(req, res),
);
router.post("/advertising/check-product-targeting-by-asin", authMiddleware, (req, res) =>
  advertisingController.checkProductTargetingByAsin(req, res),
);
router.post("/advertising/check-product-by-asin", authMiddleware, (req, res) =>
  advertisingController.checkProductByAsin(req, res),
);
router.post("/advertising/get-ad-group-list", authMiddleware, (req, res) =>
  advertisingController.getAdGroupListForCreation(req, res),
);

export default router;
