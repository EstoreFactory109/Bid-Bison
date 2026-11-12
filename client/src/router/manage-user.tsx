import ManageUser from "../modules/pages/admin/manage-user/manage-user";
import ManageAgencies from "../modules/pages/admin/manage-agencies/manage-agencies";
import EmailLogs from "../modules/pages/admin/email-logs/email-logs";
import AiHealth from "../modules/pages/admin/ai-health/ai-health";
import AccountManagers from "../modules/pages/admin/account-managers/account-managers";
export default [
  {
    path: "/manage-user",
    component: <ManageUser />,
    exact: true,
  },
  {
    path: "/manage-agencies",
    component: <ManageAgencies />,
    exact: true,
  },
  {
    path: "/email-logs",
    component: <EmailLogs />,
    exact: true,
  },
  {
    path: "/ai-health",
    component: <AiHealth />,
    exact: true,
  },
  {
    path: "/account-managers",
    component: <AccountManagers />,
    exact: true,
  },
];
