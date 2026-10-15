import React from "react";
import AddAmazonAccount from "../modules/pages/add-amazon-account";
import BookACallPage from "../modules/pages/book-a-call";
import AdvertisementReport from "../modules/pages/advertisement-report/advertisement-report";
import AiStrategies from "../modules/pages/ai-strategies/ai-strategies";
import Autopilot from "../modules/pages/autopilot/autopilot";
import CentralLog from "../modules/pages/application-logs/central-log";
import SystemErrorLog from "../modules/pages/application-logs/system-error-log";
import AdGroupList from "../modules/pages/campaign-analytics-details/ad_group";
import Dashboard from "../modules/pages/dashboard/dashboard";
import OnboardingUser from "../modules/pages/onboarding";
import Dayparting from "../modules/pages/day-parting/day-parting";
import KeywordTargeting from "../modules/pages/keyword-management/keyword-targeting/keyword-targeting";
import RecommendationAndAlerts from "../modules/pages/master-table/recommendation-alerts";
import Portfolio from "../modules/pages/portfolio";
import ProductAnalytics from "../modules/pages/product-analytics";
import RuleBook from "../modules/pages/rule-book/rule-book";
import Setting from "../modules/pages/setting";
import CancelPayment from "../modules/pages/setting/lib/cancel-payment";
import SubscriptionSuccess from "../modules/pages/setting/lib/subscription-success";
import ProductAudienceTargeting from "../modules/pages/targeting-report/product-audience-targeting";
import UserAccounts from "../modules/pages/user-accounts/user-account";

// Lazy-loaded pages — code-split for faster initial bundle
const ProductAdsList = React.lazy(() => import("../modules/pages/campaign-analytics-details/products_ads"));
const Campaign = React.lazy(() => import("../modules/pages/campaign-management"));
const ProductDetails = React.lazy(() => import("../modules/pages/master-table/product-details"));
const PlacementReport = React.lazy(() => import("../modules/pages/placement/placement"));
const Keyword = React.lazy(() => import("../modules/pages/targeting-report/keyword-report"));
const KeywordSearchTermsReport = React.lazy(() => import("../modules/pages/targeting-report/keyword-search-term-report"));
const ProductTargetSearchterm = React.lazy(() => import("../modules/pages/targeting-report/product-target-search-term"));
const SamplePreview = React.lazy(() => import("../modules/pages/sample-preview"));
const History = React.lazy(() => import("../modules/pages/history/history"));
// Admin-only (shown in "Login as user" sessions; the API refuses anyone else).
const BMate = React.lazy(() => import("../modules/pages/b-mate/b-mate"));

export default [
  {
    path: "/onboarding-user",
    component: <OnboardingUser />,
    exact: true,
  },
  {
    path: "/sample-preview",
    component: <SamplePreview />,
    exact: true,
  },
  {
    path: "/dashboard",
    component: <Dashboard />,
    exact: true,
  },
  {
    path: "/user-accounts",
    component: <UserAccounts />,
    exact: true,
  },
  {
    path: "/campaign",
    component: <Campaign />,
    exact: true,
  },
  {
    path: "/portfolio",
    component: <Portfolio />,
    exact: true,
  },
  {
    path: "/product-ads-list",
    component: <ProductAdsList />,
    exact: true,
  },
  {
    path: "/product-list",
    component: <ProductAnalytics />,
    exact: true,
  },
  {
    path: "/ad-groups",
    component: <AdGroupList />,
    exact: true,
  },
  {
    path: "/keyword-report",
    component: <Keyword />,
    exact: true,
  },
  {
    path: "/keyword-search-terms-report",
    component: <KeywordSearchTermsReport />,
    exact: true,
  },
  {
    path: "/product-audience-targeting",
    component: <ProductAudienceTargeting />,
    exact: true,
  },
  {
    path: "/product-target-search-term",
    component: <ProductTargetSearchterm />,
    exact: true,
  },
  {
    path: "/product-details",
    component: <ProductDetails />,
    exact: true,
  },
  {
    path: "/recommendation-alerts",
    component: <RecommendationAndAlerts />,
    exact: true,
  },
  {
    path: "/add-amazon-account",
    component: <AddAmazonAccount />,
    exact: true,
  },
  {
    path: "/callbackads",
    component: <Setting />,
    exact: true,
  },
  {
    path: "/callbacksp",
    component: <Setting />,
    exact: true,
  },
  {
    path: "/setting",
    component: <Setting />,
    exact: true,
  },
  {
    path: "/subscription-plan",
    component: <Setting />,
    exact: true,
  },
  {
    path: "/support",
    component: <Setting />,
    exact: true,
  },
  {
    path: "/book-a-call",
    component: <BookACallPage />,
    exact: true,
  },
  {
    path: "/subscription/checkout-success",
    component: <SubscriptionSuccess />,
    exact: true,
  },
  {
    path: "/subscription/checkout-cancel",
    component: <CancelPayment />,
    exact: true,
  },
  {
    path: "/profile",
    component: <Setting />,
    exact: true,
  },
  {
    path: "/application-logs/central-log",
    component: <CentralLog />,
    exact: true,
  },
  {
    path: "/application-logs/system-error-log",
    component: <SystemErrorLog />,
    exact: true,
  },
  {
    path: "/ai-strategies",
    component: <AiStrategies />,
    exact: true,
  },
  // One page, three tabs, three paths. The tab is part of the address so it can be
  // linked and survives a refresh; RuleBook reads it from the last path segment.
  {
    path: "/automation/ai-strategies",
    component: <RuleBook />,
    exact: true,
  },
  {
    path: "/automation/rule-book",
    component: <RuleBook />,
    exact: true,
  },
  {
    path: "/automation/stock-rules",
    component: <RuleBook />,
    exact: true,
  },
  {
    path: "/automation/autopilot",
    component: <Autopilot />,
    exact: true,
  },
  {
    path: "/history",
    component: <History />,
    exact: true,
  },
  {
    path: "/b-mate",
    component: <BMate />,
    exact: true,
  },
  {
    path: "/automation/day-parting",
    component: <Dayparting />,
    exact: true,
  },
  // Keyword Harvesting is one page with three tabs, and the tab is part of the address
  // so it can be linked and survives a refresh. KeywordTargeting reads it from the last
  // path segment, which is why the legacy path below resolves to the first tab on its
  // own — old links and bookmarks keep working without a redirect.
  {
    path: "/keyword-management/keyword-harvesting",
    component: <KeywordTargeting />,
    exact: true,
  },
  {
    path: "/keyword-management/keyword-harvesting/keyword-targeting",
    component: <KeywordTargeting />,
    exact: true,
  },
  {
    path: "/keyword-management/keyword-harvesting/negative-keyword-targeting",
    component: <KeywordTargeting />,
    exact: true,
  },
  {
    path: "/keyword-management/keyword-harvesting/manage-negatives",
    component: <KeywordTargeting />,
    exact: true,
  },
  {
    path: "/keyword-management/keyword-harvesting/automation",
    component: <KeywordTargeting />,
    exact: true,
  },
  // Legacy address, kept so existing links still open the page.
  {
    path: "/keyword-management/keyword-targeting",
    component: <KeywordTargeting />,
    exact: true,
  },
  {
    path: "/advertisement-report",
    component: <AdvertisementReport />,
    exact: true,
  },
  {
    path: "/placement",
    component: <PlacementReport />,
    exact: true,
  },
];
