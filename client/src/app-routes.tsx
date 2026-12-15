import React, { Suspense, useEffect, useRef } from "react";
import { BrowserRouter, Route, Routes, useLocation } from "react-router-dom";
import PageIndex from "./modules/pages";
import { BrandSplash } from "./modules/pages/style";
import AnnouncementBanner from "./modules/layout/announcement-banner";
import MobileGate from "./modules/layout/mobile-gate";
import { trackPageView } from "./core/tracking/track";
import { esfReplacementUrl, redirectsToEsf, type ReplacedPage } from "./core/auth/esfSession";
// import SignUp from "./modules/pages/auth/lib/sign-up";

// The public pages load on first visit (the Suspense below shows the splash meanwhile), so a
// signed-in user never downloads them and a signed-out one never downloads the app's pages.
const Login = React.lazy(() => import("./modules/pages/auth/index"));
const ClientInvitation = React.lazy(() => import("./modules/pages/client-invitation/client-invitation"));
const SignUp = React.lazy(() => import("./modules/pages/auth/sign-up"));
const AccountSetup = React.lazy(() => import("./modules/pages/auth/account-setup"));
const Forgotpassword = React.lazy(() => import("./modules/pages/reset-password/forgot-password"));
const Resetpassword = React.lazy(() => import("./modules/pages/reset-password/reset-password"));
const AcceptInvite = React.lazy(() => import("./modules/pages/auth/accept-invite"));
const Pricing = React.lazy(() => import("./modules/pages/pricing"));
const Unsubscribe = React.lazy(() => import("./modules/pages/unsubscribe"));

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

/**
 * Common login: accounts are created, passwords reset and plans bought on eStore Factory, so these old pages send people
 * there. Bid Bison staff (`?staff=1`) keep the forgot / reset password pages. Without VITE_ESF_URL the page renders as before.
 */
function OnEsf({ page, children }: { page: ReplacedPage; children: React.ReactNode }) {
  const redirect = redirectsToEsf(page, window.location.search);
  useEffect(() => {
    if (redirect) window.location.replace(esfReplacementUrl(page));
  }, [redirect, page]);
  return redirect ? <BrandSplash /> : <>{children}</>;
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
        <Suspense fallback={<BrandSplash />}>
        <Routes>
          <Route path="/sign-in" element={<Login />} />
          <Route path="/sign-up" element={<OnEsf page="sign-up"><SignUp /></OnEsf>} />
          <Route path="/account-setup" element={<AccountSetup />} />
          <Route path="/forgot-password" element={<OnEsf page="forgot-password"><Forgotpassword /></OnEsf>} />
          <Route path="/reset-password" element={<OnEsf page="reset-password"><Resetpassword /></OnEsf>} />
          {/* Account manager invitation: set a password, then sign in. */}
          <Route path="/accept-invite" element={<AcceptInvite />} />
          <Route path="/pricing" element={<OnEsf page="pricing"><Pricing /></OnEsf>} />
          {/* Email Unsubscribe links land here; it asks the person to sign in as that account first. */}
          <Route path="/unsubscribe" element={<Unsubscribe />} />
          {/* <Route path="/client-invitation" element={<ClientInvitation />} /> */}
          <Route path="/callback-ads" element={<ClientInvitation />} />
          {/* <Route path="/sign-up" component={SignUp} exact /> */}
          <Route path="/" element={<PageIndex />} />
          <Route path="*" element={<PageIndex />} />
        </Routes>
        </Suspense>
      </MobileGate>
    </BrowserRouter>
  );
}

export default AppRouter;
