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
import aiHealth from "./ai-health";
import bMate from "./b-mate";
import history from "./history";
import profit from "./profit";
import masterTable from "./master-table";
import productAnalytics from "./product-analytics";
import productDetails from "./product-details";
import recommendationAlerts from "./recommendation-alerts";
import ruleManagement from "./rule-management";
import setting from "./setting";
import targetingReport from "./targeting-report";
import { isAccountManagerSession, isAdminSession } from "../../../../core/auth/adminSession";
import accountManagers from "./account-managers";
import myAccounts from "./my-accounts";
import userAccounts from "./user-accounts";
import agencyOverview from "./agency-overview";

const getSidebarPayload = () => {
  const userData = (() => {
    try {
      return JSON.parse(localStorage.getItem("user_data"));
    } catch (e) {
      return {};
    }
  })();
  const isSwitchUser = userData?.login_source === "switch_user";
  // An account manager inside an assigned account does not get the owner's settings.
  const isManagerSession = isAccountManagerSession();

  return {
    users: [
      ...dashboard,
      // B Mate: only when Bid Bison staff (an admin through "Login as user", or an account
      // manager) are inside this account (the token's imp claim). An agency inside its client
      // also has login_source "switch_user", so that flag is not enough.
      ...(isAdminSession() ? bMate : []),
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
      ...profit,
      ...(isManagerSession ? [] : setting),
      ...bookACall,
      ...(isSwitchUser ? applicationLogs : []),
      ...userAccounts,
      // ...dayParting
    ],
    admin: [...manageUser, ...manageAgencies, ...accountManagers, ...emailLogs, ...aiHealth],
    accountManager: [...myAccounts],
    // Agencies get a standalone console — client list plus the Automation menu (AI Strategies & Rules + Day Parting).
    // The full product menu appears only after they "log in" to a specific client (user_type 3).
    agency: [...userAccounts, ...agencyOverview, ...ruleManagement()],
  };
};

export default getSidebarPayload;
