import ManageUser from "../modules/pages/admin/manage-user/manage-user";
import ManageAgencies from "../modules/pages/admin/manage-agencies/manage-agencies";
import EmailLogs from "../modules/pages/admin/email-logs/email-logs";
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
];
