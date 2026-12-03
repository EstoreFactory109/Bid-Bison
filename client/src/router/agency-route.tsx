import React from "react";
// Every page is its own chunk, loaded when first opened (rendered inside PageRouter's Suspense).
const UserAccounts = React.lazy(() => import("../modules/pages/user-accounts/user-account"));
const AgencyOverview = React.lazy(() => import("../modules/pages/agency-overview/agency-overview"));
import StaffOnly from "../component/staff-only/staff-only";
const Setting = React.lazy(() => import("../modules/pages/setting"));
const SubscriptionSuccess = React.lazy(() => import("../modules/pages/setting/lib/subscription-success"));
const CancelPayment = React.lazy(() => import("../modules/pages/setting/lib/cancel-payment"));
const RuleBook = React.lazy(() => import("../modules/pages/rule-book/rule-book"));
const Dayparting = React.lazy(() => import("../modules/pages/day-parting/day-parting"));
const Autopilot = React.lazy(() => import("../modules/pages/autopilot/autopilot"));

/**
 * Restricted route table for AGENCY accounts (user_type = 2).
 *
 * An agency has no product dashboard of its own — its home is the standalone
 * "Manage Clients" console (mirroring the admin's Manage Users/Agencies pages).
 * The full product app (dashboard, campaigns, rules, …) is reached only by
 * "logging in" to a specific client, which fully switches the session to that
 * client (user_type = 3 → the normal user route table).
 */
export default [
  { path: "/user-accounts", component: <UserAccounts />, exact: true },
  // Staff only while it is tested (an admin's "Login as user" into the agency).
  { path: "/agency-overview", component: <StaffOnly><AgencyOverview /></StaffOnly>, exact: true },
  { path: "/setting", component: <Setting />, exact: true },
  { path: "/profile", component: <Setting />, exact: true },
  { path: "/support", component: <Setting />, exact: true },
  { path: "/book-a-call", component: <Setting />, exact: true },
  { path: "/subscription-plan", component: <Setting />, exact: true },
  { path: "/callbacksp", component: <Setting />, exact: true },
  { path: "/callbackads", component: <Setting />, exact: true },
  { path: "/subscription/checkout-success", component: <SubscriptionSuccess />, exact: true },
  { path: "/subscription/checkout-cancel", component: <CancelPayment />, exact: true },
  // Same three tab paths as the seller routes — see user-route.tsx.
  { path: "/automation/ai-strategies", component: <RuleBook />, exact: true },
  { path: "/automation/rule-book", component: <RuleBook />, exact: true },
  { path: "/automation/stock-rules", component: <RuleBook />, exact: true },
  // Required because the Automation menu (sidebar/lib/rule-management.tsx) is spread into
  // the agency menu too — without this entry the sidebar would link an agency to a 404.
  { path: "/automation/autopilot", component: <Autopilot />, exact: true },
  { path: "/automation/day-parting", component: <Dayparting />, exact: true },
];
