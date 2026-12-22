import advertisementReport from "./advertisement-report";
import applicationLogs from "./application-logs";
import bookACall from "./book-a-call";
import campaignManagement from "./campaign-management";
import dashboard from "./dashboard";
import dayParting from "./day-parting";
import keywordManagement from "./keyword-management";
import manageUser from "./manage-user";
import manageAgencies from "./manage-agencies";
import emailLogs from "./email-logs";
import userActivity from "./user-activity";
import aiHealth from "./ai-health";
import bMate from "./b-mate";
import history from "./history";
import profit from "./profit";
import masterTable from "./master-table";
import productAnalytics from "./product-analytics";
import productDetails from "./product-details";
import recommendationAlerts from "./recommendation-alerts";
import ruleManagement from "./rule-management";
import targetingReport from "./targeting-report";
import { isAdminSession } from "../../../../core/auth/adminSession";
import { isPageLocked } from "../../../../core/auth/subscriptionAccess";
import accountManagers from "./account-managers";
import myAccounts from "./my-accounts";
import userAccounts from "./user-accounts";
import agencyOverview from "./agency-overview";

/** Puts a lock after every card-only page (isPageLocked), and after a section whose pages are all locked. */
const isLockedItem = (item: any): boolean =>
  item.children?.length ? item.children.every(isLockedItem) : isPageLocked(item.key);

const withLocks = (items: any[]): any[] =>
  items.map((item) => {
    const next = item.children ? { ...item, children: withLocks(item.children) } : item;
    if (!isLockedItem(item)) return next;
    return {
      ...next,
      label: <span className="d-inline-flex align-items-center gap-2" title="Add a card to use this page">{item.label}<i className="fas fa-lock fs-8 text-muted" /></span>,
    };
  });

const getSidebarPayload = () => {
  const userData = (() => {
    try {
      return JSON.parse(localStorage.getItem("user_data"));
    } catch (e) {
      return {};
    }
  })();
  const isSwitchUser = userData?.login_source === "switch_user";

  return {
    users: withLocks([
      ...dashboard,
      // B Mate: for the seller and for Bid Bison staff inside the account (since 1 Dec 2026).
      ...bMate,
      ...campaignManagement,
      ...ruleManagement(),
      // ...masterTable,
      // ...productAnalytics,
      // ...productDetails,
      ...recommendationAlerts,
      ...keywordManagement,
      // ...targetingReport,
      ...advertisementReport,
      ...history,
      // Staff only while it is tested.
      ...(isAdminSession() ? profit : []),
      // Settings are under the gear at the foot of the sidebar (My Profile, Amazon Accounts, ...), not in this list.
      ...bookACall,
      ...(isSwitchUser ? applicationLogs : []),
      ...userAccounts,
      // ...dayParting
    ]),
    admin: [...manageUser, ...manageAgencies, ...accountManagers, ...userActivity, ...emailLogs, ...aiHealth],
    accountManager: [...myAccounts],
    // Agencies get a standalone console — client list plus the Automation menu (AI Strategies & Rules + Day Parting).
    // The full product menu appears only after they "log in" to a specific client (user_type 3).
    agency: [...userAccounts, ...(isAdminSession() ? agencyOverview : []), ...ruleManagement()],
  };
};

export default getSidebarPayload;
