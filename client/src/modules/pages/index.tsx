import React, { useState, useEffect, useLayoutEffect, useContext } from "react";
import PageRouter from "../../router";
import ReconnectPromptModal from "../../component/reconnect-prompt/reconnect-prompt-modal";
import ReportAccessNotice from "../../component/reconnect-prompt/report-access-notice";
import UnadvertisedProductsModal from "../../component/unadvertised-products/unadvertised-products-modal";
import { ApprovalPanel } from "../../component/ai-activity/approval-notice";
import AccountNoticeModal from "../../component/account-notice/account-notice-modal";
import Sidebar from "../layout/sidebar";
import DemoBanner from "../../component/demo-banner";
import Header from "../layout/header";
import Footer from "../layout/footer";
import { BrandSplash } from "./style";
import { useLocation, useNavigate } from "react-router-dom";
import { safeJsonParse } from "../../config";
import { hasAuthToken } from "../../core/auth/tokenStorage";
import {
  isSubscriptionBlocked,
  isUnlockedPath,
  safeLandingPath,
  shouldShowPausedPopup,
  subscriptionPausedUntil,
  SUBSCRIPTION_REQUIRED_EVENT,
} from "../../core/auth/subscriptionAccess";
import { GlobalContext } from "../../commonContext";
import { MakeApiCall } from "../../apis/make-api-call";
import AgencyInactive from "./agency-inactive";
import SubscriptionLocked from "./subscription-locked";
import DataLoading, { useFirstFetchHold } from "./data-loading";
import AddPhoneModal from "./add-phone-modal";
import SubscriptionPausedModal from "./subscription-paused-modal";
import { isSetupIncomplete } from "../../core/auth/setupStatus";
import { rememberReturnTo } from "../../core/auth/returnTo";
import { trackAmazonConnected } from "../../core/tracking/track";
import { startActivityTracking, trackPage } from "../../core/tracking/activity";
import { homePathForUserType, isAccountManagerUserType, isNonSellerUserType } from "../../core/auth/userTypes";

/** Browser copy of the connect_amazon conversion; the server sends its own to Meta. */
function reportAmazonConnected(connectedAt: number | null | undefined): void {
  // Self-serve sellers only: not an agency on a client, not an admin's "Switch Account".
  const userType = localStorage.getItem("user_type");
  if (userType !== "3" && userType !== "4") return;
  if (localStorage.getItem("isAdmin") === "1" || localStorage.getItem("admin_data")) return;
  const userData = safeJsonParse(localStorage.getItem("user_data"), {} as any);
  if (userData?.id == null || (userData?.parent && Number(userData.parent) !== 0)) return;
  trackAmazonConnected(userData.id, connectedAt);
}

/**
 * True when the current session is locked out because its (managing) agency is
 * inactive. Admin sessions and admin "Switch Account" impersonation are exempt
 * so support can always inspect a suspended account.
 */
function isAgencyBlocked(): boolean {
  if (localStorage.getItem("isAdmin") === "1") return false;
  const userData = safeJsonParse(localStorage.getItem("user_data"));
  if (userData?.login_source === "switch_user") return false;
  const userType = localStorage.getItem("user_type");
  if (userType === "1" || isAccountManagerUserType(userType)) return false;
  return String(userData?.agency_state ?? "").toLowerCase() === "inactive";
}

// OAuth callback paths — skip credential check entirely so the OAuth token exchange can complete
const ONBOARDING_BYPASS = new Set(['/callbacksp', '/callbackads', '/add-amazon-account', '/sample-preview']);
// sessionStorage key: set to '1' once credentials confirmed, cleared on logout/new session
const CRED_CACHE_KEY = 'onboarding_credentials_ok';

function shouldSkipOnboardingCheck(): boolean {
  if (localStorage.getItem('isAdmin') === '1') return true;
  const userData = safeJsonParse(localStorage.getItem('user_data'));
  return userData?.login_source === 'switch_user';
}

/**
 * True while a wizard run is still in flight.
 *
 * The credentials check passes as soon as the ad profile is saved (step 4), but
 * the wizard continues to the plan step — which leaves the SPA for Stripe
 * Checkout and comes back to /onboarding-user. Without this, that return trip
 * would be bounced straight to the dashboard, skipping the plan step entirely.
 * `clearOnboardingKeys()` removes the key when the user finishes.
 */
function isOnboardingInProgress(): boolean {
  return localStorage.getItem('onboarding_current_step') !== null;
}

const PageIndex = () => {
  const [isTokenChecking, setIsTokenChecking] = useState(true);
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarToggle, setSidebarToggle] = useState(false);
  const [agencyBlocked, setAgencyBlocked] = useState(() => isAgencyBlocked());
  const [pausedPopup, setPausedPopup] = useState(() => shouldShowPausedPopup(location.pathname));
  const [subscriptionBlocked, setSubscriptionBlocked] = useState(() =>
    isSubscriptionBlocked()
  );
  // eStore Factory clients wait on DataLoading until their first Amazon fetch is in.
  const firstFetchHold = useFirstFetchHold(!isTokenChecking);
  const contextValue = useContext(GlobalContext);
  const selectedAccountKey = (contextValue as any)?.data?.selected_account ?? "";

  // Activity monitoring for the admin User Activity page (core/tracking/activity.ts).
  useEffect(() => { startActivityTracking(); }, []);
  useEffect(() => { trackPage(location.pathname); }, [location.pathname]);

  useEffect(() => {
    if (!hasAuthToken()) {
      // Signed out on a deep link (e.g. an email's "add your card" button):
      // remember it so login can bring them back here.
      rememberReturnTo(`${location.pathname}${location.search}`);
      navigate("/sign-in");
      return;
    }

    const userData = safeJsonParse(localStorage.getItem("user_data"));
    const userType = localStorage.getItem("user_type");
    // Account-setup (Amazon connection) only applies to genuine seller logins.
    // Admins, agencies, and any switch/impersonation session skip it.
    const isSwitchSession =
      userData?.login_source === "switch_user" ||
      localStorage.getItem("isAdmin") === "1" ||
      !!safeJsonParse(localStorage.getItem("agency_parent_data"));
    if (
      !isNonSellerUserType(userType) &&
      !isSwitchSession &&
      isSetupIncomplete(userData)
    ) {
      navigate("/account-setup", { replace: true });
      return;
    }
    // Treat /onboarding-user like / — connected users should land on dashboard,
    // not onboarding. A wizard run still in progress is the exception: it owns
    // that route until the user finishes or skips out of it.
    const isOnOnboarding =
      location.pathname === '/onboarding-user' && !isOnboardingInProgress();
    // Agencies have no dashboard of their own — they land on their client list.
    const homePath = homePathForUserType(userType);
    const intendedPath =
      location?.pathname === "/" || isOnOnboarding
        ? homePath
        : `${location?.pathname}${location?.search}`;

    // Where to go when the connection probe cannot answer.
    //
    // Failing open is right — a transient error must never strand a working
    // account — but the destination has to be somewhere the user can actually
    // land. `intendedPath` is /dashboard for a seller, which is not an unlocked
    // path, so for anyone without a live subscription failing open means the
    // lockout screen. With the collect-card toggle ON that is every brand-new
    // signup (stripe_status is null until the wizard's billing step), so a single
    // failed probe hands them "Choose a Plan" instead of onboarding.
    //
    // Someone already on the wizard stays there; everyone else gets the same
    // lockout-aware landing the login page uses.
    const fallbackPath =
      location.pathname === "/onboarding-user"
        ? "/onboarding-user"
        : safeLandingPath(intendedPath);

    // Admins, agency users, admin switch sessions, and OAuth callback paths skip the credentials check
    if (
      isNonSellerUserType(userType) ||
      shouldSkipOnboardingCheck() ||
      ONBOARDING_BYPASS.has(location.pathname)
    ) {
      setIsTokenChecking(false);
      navigate(intendedPath, { replace: true });
      return;
    }

    // Fast path: credentials already confirmed this session — no API call needed
    if (sessionStorage.getItem(CRED_CACHE_KEY) === "1") {
      // Connected user trying to reach onboarding → send to dashboard
      setIsTokenChecking(false);
      navigate(isOnOnboarding ? (userType === "1" ? "/manage-user" : "/dashboard") : intendedPath, { replace: true });
      return;
    }

    // Keep isTokenChecking=true (loading screen) until we know where to send the user.
    // This prevents ANY dashboard content from flashing before the redirect.
    (MakeApiCall("onboarding/status", "get", null, true) as Promise<any>)
      .then((res) => {
        // MakeApiCall wraps httpClient which wraps axios, so the server's JSON lives at res.data.
        // Backend envelope: { status: bool, data: { spConnected, adsConnected } }
        // → full shape seen here: { status: true, data: { status: bool, data: { spConnected, adsConnected } } }
        const backendConfirmed = res?.status === true && res?.data?.status === true;
        const spOk = res?.data?.data?.spConnected;
        const adsOk = res?.data?.data?.adsConnected;

        if (backendConfirmed && spOk && adsOk) {
          sessionStorage.setItem(CRED_CACHE_KEY, "1");
          reportAmazonConnected(res?.data?.data?.connectedAt);
          setIsTokenChecking(false);
          navigate(intendedPath, { replace: true });
        } else if (backendConfirmed) {
          // Backend explicitly confirmed credentials are missing — send to onboarding
          setIsTokenChecking(false);
          navigate("/onboarding-user", { replace: true });
        } else {
          // API or backend error — fail open so transient errors never lock out a connected user
          setIsTokenChecking(false);
          navigate(fallbackPath, { replace: true });
        }
      })
      .catch(() => {
        // Network error — fail open
        setIsTokenChecking(false);
        navigate(fallbackPath, { replace: true });
      });
  }, []);

  // Refresh the session's stripe_status / agency_state once per app load.
  // Both lockouts read localStorage, which is otherwise only written at login —
  // so without this a tab opened before the trial ended would stay unlocked
  // until the next sign-in. POST /user-token returns a freshly sanitized user
  // row plus a re-resolved agency_state.
  useEffect(() => {
    if (isTokenChecking || !hasAuthToken()) return;
    // Switch/impersonation sessions bypass both lockouts anyway, and refreshing
    // under a borrowed token has nothing to gain — leave their session alone.
    if (localStorage.getItem("isAdmin") === "1" || shouldSkipOnboardingCheck()) return;

    let cancelled = false;
    (MakeApiCall("user-token", "post", null, true) as Promise<any>)
      .then((res) => {
        if (cancelled || !res?.status) return;
        const fresh = res?.data?.user_data ?? res?.data?.data?.user_data;
        if (!fresh) return;

        const stored = safeJsonParse(localStorage.getItem("user_data"), {});
        // login_source is a client-side concept the server doesn't echo back;
        // losing it would break the switch-session exemptions.
        const merged = { ...stored, ...fresh, login_source: stored?.login_source };
        localStorage.setItem("user_data", JSON.stringify(merged));
        contextValue?.updateCommonGlobalVal({ user_data: JSON.stringify(merged) });

        setAgencyBlocked(isAgencyBlocked());
        setSubscriptionBlocked(isSubscriptionBlocked());
        setPausedPopup(shouldShowPausedPopup(location.pathname));
      })
      .catch(() => {
        // Fail open — a transient error must never lock out a valid session.
      });

    return () => {
      cancelled = true;
    };
  }, [isTokenChecking]);

  // Onboarding guard: redirect to /onboarding-user if SP-API or Ads credentials
  // are not yet connected. Runs on every route change so direct URL access is blocked.
  // Bypasses callback paths (OAuth must process first) and caches the passing result
  // in sessionStorage to avoid repeated API calls within the same session.
  useEffect(() => {
    if (isTokenChecking) return;
    if (!hasAuthToken()) return;
    if (ONBOARDING_BYPASS.has(location.pathname)) return;

    const userType = localStorage.getItem('user_type');
    if (isNonSellerUserType(userType) || shouldSkipOnboardingCheck()) return;

    // A wizard run still in progress owns /onboarding-user — the credentials
    // check passes from step 4 onward, but the plan step comes after it.
    if (location.pathname === '/onboarding-user' && isOnboardingInProgress()) return;

    const isOnOnboarding = location.pathname === '/onboarding-user';

    // Fast path: credentials already confirmed this session
    if (sessionStorage.getItem(CRED_CACHE_KEY) === '1') {
      // Connected user trying to reach onboarding → send to dashboard
      if (isOnOnboarding) navigate('/dashboard', { replace: true });
      return;
    }

    (MakeApiCall('onboarding/status', 'get', null, true) as Promise<any>)
      .then((res) => {
        const backendConfirmed = res?.status === true && res?.data?.status === true;
        const spOk = res?.data?.data?.spConnected;
        const adsOk = res?.data?.data?.adsConnected;

        if (backendConfirmed && spOk && adsOk) {
          sessionStorage.setItem(CRED_CACHE_KEY, '1');
          reportAmazonConnected(res?.data?.data?.connectedAt);
          // Connected user trying to reach onboarding → send to dashboard
          if (isOnOnboarding) navigate('/dashboard', { replace: true });
        } else if (backendConfirmed) {
          // Credentials missing — send to onboarding only if not already there
          if (!isOnOnboarding) navigate('/onboarding-user', { replace: true });
        }
        // else: API or backend error — fail open
      })
      .catch(() => {
        // Network error — fail open
      });
  }, [location.pathname, isTokenChecking]);

  // Lockouts: re-evaluate on every navigation, and react to a mid-session 403
  // (AGENCY_INACTIVE / SUBSCRIPTION_REQUIRED) surfaced by the axios interceptor.
  useEffect(() => {
    setAgencyBlocked(isAgencyBlocked());
    setSubscriptionBlocked(isSubscriptionBlocked());
    setPausedPopup(shouldShowPausedPopup(location.pathname));

    const onAgencyInactive = () => setAgencyBlocked(true);
    const onSubscriptionRequired = () => setSubscriptionBlocked(true);

    window.addEventListener("agency-inactive", onAgencyInactive);
    window.addEventListener(SUBSCRIPTION_REQUIRED_EVENT, onSubscriptionRequired);
    return () => {
      window.removeEventListener("agency-inactive", onAgencyInactive);
      window.removeEventListener(SUBSCRIPTION_REQUIRED_EVENT, onSubscriptionRequired);
    };
  }, [location.pathname, isTokenChecking]);

  useLayoutEffect(() => {
    function updateSize() {
      if (window.innerWidth >= 992) {
        setSidebarToggle(false);
      }
    }
    window.addEventListener("resize", updateSize);
    return () => window.removeEventListener("resize", updateSize);
  }, []);

  useEffect(() => {
    document.body.style.overflow = sidebarToggle ? "hidden" : "";
  }, [sidebarToggle]);

  return (
    <>
      {isTokenChecking ? (
        // Stands in for the whole app while we work out where to send the user,
        // so it takes the full viewport and centres itself in it.
        <BrandSplash />
      ) : agencyBlocked ? (
        <AgencyInactive />
      ) : firstFetchHold && !subscriptionBlocked ? (
        <DataLoading status={firstFetchHold} />
      ) : subscriptionBlocked && !isUnlockedPath(location.pathname) ? (
        // Unlike the agency lockout, this one keeps the billing, settings and
        // support routes reachable — otherwise "Choose a Plan" would have
        // nowhere to land.
        <>
          <SubscriptionLocked />
          {/* A team notice reaches a locked account too. */}
          <AccountNoticeModal />
        </>
      ) : (
        <div className="page d-flex flex-row flex-column-fluid">
          <Sidebar
            sidebarToggle={sidebarToggle}
            setSidebarToggle={setSidebarToggle}
          />
          <div
            className="wrapper d-flex flex-column flex-row-fluid"
            id="kt_wrapper"
          >
            <Header
              sidebarToggle={sidebarToggle}
              setSidebarToggle={setSidebarToggle}
            />
            {/* Above every page, not on the one screen that happens to have fixtures: demo
                mode is remembered for the tab, so without this a seller who opened one screen
                with ?demo=1 and then clicked anywhere else saw a page of failures with
                nothing explaining why. Renders nothing at all when demo mode is off. */}
            <DemoBanner />
            <div
              className="content d-flex flex-column flex-column-fluid"
              id="kt_content"
            >
              <AddPhoneModal />
              {sidebarToggle && (
                <div
                  onClick={() => setSidebarToggle(false)}
                  style={{
                    background: "rgba(0,0,0,0.45)",
                    position: "fixed",
                    inset: 0,
                    zIndex: 1049,
                  }}
                />
              )}

              <PageRouter key={selectedAccountKey} />
              {/* Shown when Amazon has revoked an authorisation. Before this the only sign
                  was Amazon's raw error on whatever page the seller happened to open. */}
              <ReconnectPromptModal />
              <ReportAccessNotice />
              {/* Products with stock and no running campaign, once a day. */}
              <UnadvertisedProductsModal />
              <ApprovalPanel />
              {/* A one-off message the team left for this account. */}
              <AccountNoticeModal />
              <SubscriptionPausedModal
                open={pausedPopup}
                pausedUntil={subscriptionPausedUntil(
                  safeJsonParse(localStorage.getItem("user_data"))
                )}
                onResumed={() => setPausedPopup(false)}
              />
            </div>
            <Footer />
          </div>
        </div>
      )}
    </>
  );
};

export default PageIndex;
