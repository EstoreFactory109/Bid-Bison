import ManageUser from "../modules/pages/admin/manage-user/manage-user";
import ManageAgencies from "../modules/pages/admin/manage-agencies/manage-agencies";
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
];
