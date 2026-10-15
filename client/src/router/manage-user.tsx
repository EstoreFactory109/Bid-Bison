import ManageUser from "../modules/pages/admin/manage-user/manage-user";
import ManageAgencies from "../modules/pages/admin/manage-agencies/manage-agencies";
import EmailLogs from "../modules/pages/admin/email-logs/email-logs";
import BMate from "../modules/pages/admin/b-mate/b-mate";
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
    path: "/b-mate",
    component: <BMate />,
    exact: true,
  },
];
