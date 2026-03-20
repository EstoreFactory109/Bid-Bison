import { lazy } from "react";
import ManageUser from "../modules/pages/admin/manage-user/manage-user";
export default [
  {
    path: "/manage-user",
    component: <ManageUser />,
    exact: true,
  },
];
