import React, { Suspense, useEffect, useRef } from "react";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
// import Page from "./modules/pages";
import Login from "./modules/pages/auth/index";
import PageIndex from "./modules/pages";
import ClientInvitation from "./modules/pages/client-invitation/client-invitation";
import SignUp from "./modules/pages/auth/sign-up";
import AccountSetup from "./modules/pages/auth/account-setup";
import Forgotpassword from "./modules/pages/reset-password/forgot-password";
import Resetpassword from "./modules/pages/reset-password/reset-password";
import AcceptInvite from "./modules/pages/auth/accept-invite";
import Pricing from "./modules/pages/pricing";
import AnnouncementBanner from "./modules/layout/announcement-banner";
import MobileGate from "./modules/layout/mobile-gate";
import { trackPageView } from "./core/tracking/track";
// import SignUp from "./modules/pages/auth/lib/sign-up";

/**
 * Meta PageView on every in-app navigation. index.html already counted the first
 * load, so the first run is skipped. GA4 needs nothing: enhanced measurement tracks
 * history changes itself.
 */
function RouteTracker() {
  const { pathname } = useLocation();
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    trackPageView();
  }, [pathname]);
  return null;
}

function AppRouter() {
  return (
    // basename="/egas"
    <BrowserRouter>
      <RouteTracker />
      {/* Inside the router so it can read the path: the Amazon OAuth callbacks
          have to render on a phone even though nothing else does. */}
      <MobileGate>
        <AnnouncementBanner />
        <Routes>
          <Route path="/sign-in" element={<Login />} />
          <Route path="/sign-up" element={<SignUp />} />
          <Route path="/account-setup" element={<AccountSetup />} />
          <Route path="/forgot-password" element={<Forgotpassword />} />
          <Route path="/reset-password" element={<Resetpassword />} />
          {/* Account manager invitation: set a password, then sign in. */}
          <Route path="/accept-invite" element={<AcceptInvite />} />
          <Route path="/pricing" element={<Pricing />} />
          {/* <Route path="/client-invitation" element={<ClientInvitation />} /> */}
          <Route path="/callback-ads" element={<ClientInvitation />} />
          {/* <Route path="/sign-up" component={SignUp} exact /> */}
          <Route path="/" element={<PageIndex />} />
          <Route path="*" element={<PageIndex />} />
        </Routes>
      </MobileGate>
    </BrowserRouter>
  );
}

export default AppRouter;
