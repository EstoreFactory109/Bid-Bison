import React, { Suspense } from "react";
import { Navigate, Route, Routes, useLocation, useNavigate } from "react-router-dom";
import ErrorBoundary from "../component/error-boundary/ErrorBoundary";

import manageUser from "./manage-user";
import userRoute from "./user-route";
import agencyRoute from "./agency-route";
import accountManagerRoute from "./account-manager-route";
import { homePathForUserType, isAccountManagerUserType } from "../core/auth/userTypes";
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

/**
 * A path no route matches. It used to render nothing: the sidebar and header loaded and the
 * page stayed empty, with no hint why (tester, Nov 2026: /autopilot instead of
 * /automation/autopilot). A short path that is the last part of exactly one real route
 * (/autopilot, /rule-book) goes there, keeping the query; anything else says the page is not
 * available, with a way home. "/" is left to the shell, which sends it to the home page.
 */
/** Old or mistyped addresses with a known real page (a bookmark or an email link to /settings). */
const PATH_ALIASES: Record<string, string> = { "/settings": "/setting" };

export const UnknownPath = ({ paths, userType }: { paths: string[]; userType: string | null }) => {
  const { pathname, search } = useLocation();
  const navigate = useNavigate();
  if (pathname === "/") return null;
  const alias = PATH_ALIASES[pathname.replace(/\/+$/, "")];
  if (alias && paths.includes(alias)) return <Navigate to={`${alias}${search}`} replace />;
  const last = pathname.replace(/\/+$/, "").split("/").pop() ?? "";
  const matches = last ? paths.filter((p) => p !== pathname && p.split("/").pop() === last) : [];
  if (matches.length === 1) return <Navigate to={`${matches[0]}${search}`} replace />;
  return (
    <div className="d-flex justify-content-center align-items-center" style={{ minHeight: "60vh", padding: "2rem" }}>
      <div className="text-center" style={{ maxWidth: 440 }}>
        <h4 className="mb-2">This page is not available</h4>
        <p className="text-muted mb-4">The address may be out of date. Use the menu, or go to your home page.</p>
        <button type="button" className="btn btn-primary" onClick={() => navigate(homePathForUserType(userType), { replace: true })}>
          Go to home page
        </button>
      </div>
    </div>
  );
};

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
        <Route
          path="*"
          element={<UnknownPath paths={(Routes_ ?? []).map((r: any) => String(r?.path ?? "")).filter((p) => p && !p.includes(":") && !p.includes("*"))} userType={userType} />}
        />
      </Routes>
    </Suspense>
    </ErrorBoundary>
  );
};

export default PageRouter;
