import React, { Suspense } from "react";
import { Route, Routes } from "react-router-dom";

import manageUser from "./manage-user";
import userRoute from "./user-route";
import agencyRoute from "./agency-route";
import accountManagerRoute from "./account-manager-route";
import { isAccountManagerUserType } from "../core/auth/userTypes";
import { ACCOUNT_SETTINGS_PATHS, isAccountManagerSession } from "../core/auth/adminSession";
// export const Routes_ =
//   localStorage.getItem("user_type") == 1 ||
//     ? [...manageUser]
//     : [...manageUser, ...catelogManagement, ...setting];

// export const Routes_ = [...manageUser, ...catelogManagement, ...setting];
const PageRouter = () => {
  // const Routes_ =
  //   localStorage.getItem("user_type") == 1
  //     ? [...manageUser]
  //     : [
  //         ...dashboard,
  //         ...campaignManagement,
  //         ...masterTable,
  //         ...setting,
  //         ...applicationLog,
  //         ...ruleManagement,
  //         // ...ruleBook,
  //         ...advertisementReport,
  //         // ...targetingReport,
  //         // ...keywordManagement,
  //         ...userAccounts,
  //         // ...dayParting
  //       ];

  const userType = localStorage.getItem("user_type");
  const Routes_ =
    userType === "1"
      ? [...manageUser]
      : userType === "2"
      ? [...agencyRoute]
      : isAccountManagerUserType(userType)
      ? [...accountManagerRoute]
      : isAccountManagerSession()
      // An account manager inside an assigned account: the owner's settings pages do not
      // exist for them (the unmatched path falls through to the shell's default).
      ? userRoute.filter((r) => !ACCOUNT_SETTINGS_PATHS.has(r.path))
      : [...userRoute];

  // const Routes_ = [...manageUser, ...dashboard];

  return (
    <Suspense fallback={<div className="d-flex justify-content-center align-items-center" style={{ height: "60vh" }}><div className="spinner-border text-primary" role="status" /></div>}>
      <Routes>
        {Routes_?.map((d, i) => {
          return (
            <Route
              key={i}
              path={d?.path}
              element={d?.component}
              exact={d?.exact}
            />
          );
        })}
      </Routes>
    </Suspense>
  );
};

export default PageRouter;
