import MyAccounts from "../modules/pages/account-manager/my-accounts";

/** An account manager's own portal (user_type 5): only the accounts assigned to them. */
export default [
  {
    path: "/my-accounts",
    component: <MyAccounts />,
    exact: true,
  },
];
