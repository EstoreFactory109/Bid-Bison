import React from "react";
// Every page is its own chunk, loaded when first opened (rendered inside PageRouter's Suspense).
const ManageUser = React.lazy(() => import("../modules/pages/admin/manage-user/manage-user"));
const ManageAgencies = React.lazy(() => import("../modules/pages/admin/manage-agencies/manage-agencies"));
const UserActivity = React.lazy(() => import("../modules/pages/admin/user-activity/user-activity"));
const EmailLogs = React.lazy(() => import("../modules/pages/admin/email-logs/email-logs"));
const AiHealth = React.lazy(() => import("../modules/pages/admin/ai-health/ai-health"));
const AccountManagers = React.lazy(() => import("../modules/pages/admin/account-managers/account-managers"));
const GoogleDriveCallback = React.lazy(() => import("../modules/pages/admin/google-drive-callback/google-drive-callback"));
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
    path: "/user-activity",
    component: <UserActivity />,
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
  {
    // Google's redirect URI after "Connect Google Drive" (Manage Users).
    path: "/google-drive-callback",
    component: <GoogleDriveCallback />,
    exact: true,
  },
];
