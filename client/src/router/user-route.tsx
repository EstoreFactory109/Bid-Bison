import React from "react";
import { EsfAccountGate } from "../modules/pages/setting/esf-account-redirect";

// Every page is lazy: its code (and the chart / spreadsheet libraries it pulls in) loads when it is
// first opened, inside PageRouter's Suspense, instead of with the app shell.
const AddAmazonAccount = React.lazy(() => import("../modules/pages/add-amazon-account"));
const BookACallPage = React.lazy(() => import("../modules/pages/book-a-call"));
const AdvertisementReport = React.lazy(() => import("../modules/pages/advertisement-report/advertisement-report"));
const AiStrategies = React.lazy(() => import("../modules/pages/ai-strategies/ai-strategies"));
const Autopilot = React.lazy(() => import("../modules/pages/autopilot/autopilot"));
const CentralLog = React.lazy(() => import("../modules/pages/application-logs/central-log"));
const SystemErrorLog = React.lazy(() => import("../modules/pages/application-logs/system-error-log"));
const AdGroupList = React.lazy(() => import("../modules/pages/campaign-analytics-details/ad_group"));
const Dashboard = React.lazy(() => import("../modules/pages/dashboard/dashboard"));
const OnboardingUser = React.lazy(() => import("../modules/pages/onboarding"));
const Dayparting = React.lazy(() => import("../modules/pages/day-parting/day-parting"));
const KeywordTargeting = React.lazy(() => import("../modules/pages/keyword-management/keyword-targeting/keyword-targeting"));
const RecommendationAndAlerts = React.lazy(() => import("../modules/pages/master-table/recommendation-alerts"));
const Portfolio = React.lazy(() => import("../modules/pages/portfolio"));
const ProductAnalytics = React.lazy(() => import("../modules/pages/product-analytics"));
const RuleBook = React.lazy(() => import("../modules/pages/rule-book/rule-book"));
const Setting = React.lazy(() => import("../modules/pages/setting"));
const CancelPayment = React.lazy(() => import("../modules/pages/setting/lib/cancel-payment"));
const SubscriptionSuccess = React.lazy(() => import("../modules/pages/setting/lib/subscription-success"));
const ProductAudienceTargeting = React.lazy(() => import("../modules/pages/targeting-report/product-audience-targeting"));
const UserAccounts = React.lazy(() => import("../modules/pages/user-accounts/user-account"));
const ProductAdsList = React.lazy(() => import("../modules/pages/campaign-analytics-details/products_ads"));
const Campaign = React.lazy(() => import("../modules/pages/campaign-management"));
const ProductDetails = React.lazy(() => import("../modules/pages/master-table/product-details"));
const PlacementReport = React.lazy(() => import("../modules/pages/placement/placement"));
const Keyword = React.lazy(() => import("../modules/pages/targeting-report/keyword-report"));
const KeywordSearchTermsReport = React.lazy(() => import("../modules/pages/targeting-report/keyword-search-term-report"));
const ProductTargetSearchterm = React.lazy(() => import("../modules/pages/targeting-report/product-target-search-term"));
const SamplePreview = React.lazy(() => import("../modules/pages/sample-preview"));
const History = React.lazy(() => import("../modules/pages/history/history"));
const Profit = React.lazy(() => import("../modules/pages/profit/profit"));
import StaffOnly from "../component/staff-only/staff-only";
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
    component: <EsfAccountGate page=<AddAmazonAccount /> />,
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
    component: <EsfAccountGate page=<Setting /> />,
    exact: true,
  },
  {
    path: "/subscription-plan",
    component: <EsfAccountGate page=<Setting /> />,
    exact: true,
  },
  {
    path: "/support",
    component: <EsfAccountGate page=<Setting /> />,
    exact: true,
  },
  {
    path: "/book-a-call",
    component: <BookACallPage />,
    exact: true,
  },
  {
    path: "/subscription/checkout-success",
    component: <EsfAccountGate page=<SubscriptionSuccess /> />,
    exact: true,
  },
  {
    path: "/subscription/checkout-cancel",
    component: <EsfAccountGate page=<CancelPayment /> />,
    exact: true,
  },
  {
    path: "/profile",
    component: <EsfAccountGate page=<Setting /> />,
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
    path: "/profit",
    // Staff only while it is tested (an admin's "Login as user"); sellers do not see it yet.
    component: <StaffOnly><Profit /></StaffOnly>,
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
