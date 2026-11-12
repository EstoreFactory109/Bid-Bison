import React, { Suspense } from "react";
import { Route, Routes, useLocation } from "react-router-dom";
import ErrorBoundary from "../component/error-boundary/ErrorBoundary";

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
// Shown in place of a crashed page. The sidebar and header stay usable, and moving to
// another page clears the error (resetKey).
const PageCrashFallback = (_error: Error, reset: () => void) => (
  <div className="d-flex justify-content-center align-items-center" style={{ minHeight: "60vh", padding: "2rem" }}>
    <div className="text-center" style={{ maxWidth: 440 }}>
      <h4 className="mb-2">Something went wrong on this page</h4>
      <p className="text-muted mb-4">Please reload the page. If the problem persists, contact support.</p>
      <div className="d-flex gap-3 justify-content-center">
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          Reload page
        </button>
        <button type="button" className="btn btn-light" onClick={reset}>
          Try again
        </button>
      </div>
    </div>
  </div>
);

const PageRouter = () => {
  const { pathname } = useLocation();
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
    <ErrorBoundary resetKey={pathname} fallback={PageCrashFallback}>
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
    </ErrorBoundary>
  );
};

export default PageRouter;
