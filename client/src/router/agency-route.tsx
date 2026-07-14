import UserAccounts from "../modules/pages/user-accounts/user-account";
import Setting from "../modules/pages/setting";
import SubscriptionSuccess from "../modules/pages/setting/lib/subscription-success";
import CancelPayment from "../modules/pages/setting/lib/cancel-payment";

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
  { path: "/setting", component: <Setting />, exact: true },
  { path: "/profile", component: <Setting />, exact: true },
  { path: "/support", component: <Setting />, exact: true },
  { path: "/book-a-call", component: <Setting />, exact: true },
  { path: "/subscription-plan", component: <Setting />, exact: true },
  { path: "/callbacksp", component: <Setting />, exact: true },
  { path: "/callbackads", component: <Setting />, exact: true },
  { path: "/subscription/checkout-success", component: <SubscriptionSuccess />, exact: true },
  { path: "/subscription/checkout-cancel", component: <CancelPayment />, exact: true },
];
