import React, { Suspense } from "react";
import { Route, Routes } from "react-router-dom";

import manageUser from "./manage-user";
import userRoute from "./user-route";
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

  const Routes_ =
    localStorage.getItem("user_type") === "1" ? [...manageUser] : [...userRoute];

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
