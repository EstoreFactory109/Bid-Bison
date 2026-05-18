import advertisementReport from "./advertisement-report";
import applicationLogs from "./application-logs";
import campaignManagement from "./campaign-management";
import dashboard from "./dashboard";
import dayParting from "./day-parting";
import keywordManagement from "./keyword-management";
import manageUser from "./manage-user";
import masterTable from "./master-table";
import productAnalytics from "./product-analytics";
import productDetails from "./product-details";
import recommendationAlerts from "./recommendation-alerts";
import ruleBook from "./rule-book";
import ruleManagement from "./rule-management";
import setting from "./setting";
import targetingReport from "./targeting-report";
import userAccounts from "./user-accounts";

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
    users: [
      ...dashboard,
      ...campaignManagement,
      // ...ruleBook,
      ...ruleManagement,
      // ...masterTable,
      // ...productAnalytics,
      // ...productDetails,
      ...recommendationAlerts,
      // ...keywordManagement,
      // ...targetingReport,
      ...(isSwitchUser ? advertisementReport : []),
      ...setting,
      ...(isSwitchUser ? applicationLogs : []),
      ...userAccounts,
      // ...dayParting
    ],
    admin: [...manageUser],
  };
};

export default getSidebarPayload;
