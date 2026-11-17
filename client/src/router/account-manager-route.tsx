import React from "react";
// Every page is its own chunk, loaded when first opened (rendered inside PageRouter's Suspense).
const MyAccounts = React.lazy(() => import("../modules/pages/account-manager/my-accounts"));

/** An account manager's own portal (user_type 5): only the accounts assigned to them. */
export default [
  {
    path: "/my-accounts",
    component: <MyAccounts />,
    exact: true,
  },
];
