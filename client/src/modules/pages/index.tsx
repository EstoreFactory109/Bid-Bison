import React, { useState, useEffect, useLayoutEffect, useContext } from "react";
import { Modal } from "antd";
import PageRouter from "../../router";
import Sidebar from "../layout/sidebar";
import Header from "../layout/header";
import Footer from "../layout/footer";
import { PageJsWrapper } from "./style";
import { useLocation, useNavigate } from "react-router-dom";
import { safeJsonParse } from "../../config";
import { hasAuthToken } from "../../core/auth/tokenStorage";
import { GlobalContext } from "../../commonContext";
import { MakeApiCall } from "../../apis/make-api-call";
import AgencyInactive from "./agency-inactive";
import AddPhoneModal from "./add-phone-modal";

/**
 * True when the current session is locked out because its (managing) agency is
 * inactive. Admin sessions and admin "Switch Account" impersonation are exempt
 * so support can always inspect a suspended account.
 */
function isAgencyBlocked(): boolean {
  if (localStorage.getItem("isAdmin") === "1") return false;
  const userData = safeJsonParse(localStorage.getItem("user_data"));
  if (userData?.login_source === "switch_user") return false;
  if (localStorage.getItem("user_type") === "1") return false;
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

const PageIndex = () => {
  const [isTokenChecking, setIsTokenChecking] = useState(true);
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarToggle, setSidebarToggle] = useState(false);
  const [showPlanAlert, setShowPlanAlert] = useState(false);
  const [agencyBlocked, setAgencyBlocked] = useState(() => isAgencyBlocked());
  const contextValue = useContext(GlobalContext);
  const selectedAccountKey = (contextValue as any)?.data?.selected_account ?? "";

  useEffect(() => {
    if (!hasAuthToken()) {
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
    const migrationStatus = Number(userData?.migration_status);
    if (
      userType !== "1" &&
      userType !== "2" &&
      !isSwitchSession &&
      (migrationStatus === 0 || migrationStatus === 2)
    ) {
      navigate("/account-setup", { replace: true });
      return;
    }
    // Treat /onboarding-user like / — connected users should land on dashboard, not onboarding
    const isOnOnboarding = location.pathname === '/onboarding-user';
    // Agencies have no dashboard of their own — they land on their client list.
    const homePath =
      userType === "1" ? "/manage-user" : userType === "2" ? "/user-accounts" : "/dashboard";
    const intendedPath =
      location?.pathname === "/" || isOnOnboarding
        ? homePath
        : `${location?.pathname}${location?.search}`;

    // Admins, agency users, admin switch sessions, and OAuth callback paths skip the credentials check
    if (
      userType === "1" ||
      userType === "2" ||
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
          setIsTokenChecking(false);
          navigate(intendedPath, { replace: true });
        } else if (backendConfirmed) {
          // Backend explicitly confirmed credentials are missing — send to onboarding
          setIsTokenChecking(false);
          navigate("/onboarding-user", { replace: true });
        } else {
          // API or backend error — fail open so transient errors never lock out a connected user
          setIsTokenChecking(false);
          navigate(intendedPath, { replace: true });
        }
      })
      .catch(() => {
        // Network error — fail open
        setIsTokenChecking(false);
        navigate(intendedPath, { replace: true });
      });
  }, []);

  useEffect(() => {
    if (!isTokenChecking) {
      if (!hasAuthToken()) {
        setShowPlanAlert(false);
        return;
      }

      const currentPath = location?.pathname || "";
      const isAuthRoute =
        currentPath === "/sign-in" ||
        currentPath === "/sign-up" ||
        currentPath === "/forgot-password" ||
        currentPath === "/reset-password";
      if (isAuthRoute) {
        setShowPlanAlert(false);
        return;
      }

      const userData = safeJsonParse(localStorage.getItem("user_data"));

      // ── Hard suppression: admin accounts and active subscribers must
      //    NEVER see this modal, regardless of path or any other condition.
      const userType = String(
        userData?.user_type ?? localStorage.getItem("user_type") ?? ""
      ).trim();
      const stripeStatus = String(userData?.stripe_status || "").toLowerCase();

      if (userType === "1" || stripeStatus === "active") {
        setShowPlanAlert(false);
        return;
      }

      const isAllowed =
        stripeStatus === "trialing" ||
        stripeStatus === "canceling";
      if (isAllowed) {
        setShowPlanAlert(false);
      } else if (
        location?.pathname === "/subscription-plan" ||
        location?.pathname === "/subscription/checkout-success" ||
        location?.pathname === "/setting" ||
        location?.pathname === "/support" ||
        location?.pathname === "/book-a-call" ||
        location?.pathname === "/sample-preview"
      ) {
        setShowPlanAlert(false);
      } else if (currentPath !== "/manage-user" && currentPath !== "/subscription-plan") {
        setShowPlanAlert(true);
      } else {
        setShowPlanAlert(false);
      }
    }
  }, [location.pathname, isTokenChecking]);

  // Onboarding guard: redirect to /onboarding-user if SP-API or Ads credentials
  // are not yet connected. Runs on every route change so direct URL access is blocked.
  // Bypasses callback paths (OAuth must process first) and caches the passing result
  // in sessionStorage to avoid repeated API calls within the same session.
  useEffect(() => {
    if (isTokenChecking) return;
    if (!hasAuthToken()) return;
    if (ONBOARDING_BYPASS.has(location.pathname)) return;

    const userType = localStorage.getItem('user_type');
    if (userType === '1' || userType === '2' || shouldSkipOnboardingCheck()) return;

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

  // Agency lockout: re-evaluate on every navigation, and react to a mid-session
  // 403 AGENCY_INACTIVE surfaced by the axios interceptor (window event).
  useEffect(() => {
    setAgencyBlocked(isAgencyBlocked());
    const onInactive = () => setAgencyBlocked(true);
    window.addEventListener("agency-inactive", onInactive);
    return () => window.removeEventListener("agency-inactive", onInactive);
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
        <PageJsWrapper style={{ height: "100%" }}>
          <div style={{ height: "100%" }}>
            <svg>
              <text
                x="50%"
                y="50%"
                dy=".35em"
                textAnchor="middle"
                style={{
                  fontSize: window.innerWidth >= 992 ? "100px" : "70px",
                  fontWeight: "800",
                }}
              >
                Bid Bison
              </text>
            </svg>
          </div>
        </PageJsWrapper>
      ) : agencyBlocked ? (
        <AgencyInactive />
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
            <div
              className="content d-flex flex-column flex-column-fluid"
              id="kt_content"
            >
              <AddPhoneModal />
              {showPlanAlert && (
                <Modal
                  open={showPlanAlert}
                  maskClosable={false}
                  closable={false}
                  keyboard={false}
                  width={500}
                  centered
                  className="subscription-required-modal"
                  styles={{
                    body: { padding: 0 },
                    header: { display: "none" },
                    footer: { display: "none" },
                  }}
                >
                  <div className="subscription-modal-content">
                    <style>{`
                      .subscription-required-modal .ant-modal-content {
                        border-radius: 20px;
                        overflow: hidden;
                        box-shadow: 0 25px 50px rgba(0, 0, 0, 0.28);
                        border: none;
                      }
                      .subscription-modal-content {
                        background: linear-gradient(135deg, var(--color-primary) 0%, var(--color-primary-active) 100%);
                        color: white;
                        position: relative;
                        overflow: hidden;
                      }
                      .subscription-modal-content::before {
                        content: '';
                        position: absolute;
                        top: -50%;
                        right: -50%;
                        width: 200%;
                        height: 200%;
                        background: radial-gradient(circle, rgba(255,255,255,0.1) 0%, transparent 70%);
                        animation: float 6s ease-in-out infinite;
                      }
                      @keyframes float {
                        0%, 100% { transform: translate(0, 0) rotate(0deg); }
                        50% { transform: translate(-20px, -20px) rotate(180deg); }
                      }
                      @keyframes slideInUp {
                        0% { transform: translateY(30px); opacity: 0; }
                        100% { transform: translateY(0); opacity: 1; }
                      }
                      @keyframes pulse {
                        0% { transform: scale(1); }
                        50% { transform: scale(1.05); }
                        100% { transform: scale(1); }
                      }
                      .modal-icon { animation: pulse 2s ease-in-out infinite; }
                      .modal-content-inner {
                        position: relative;
                        z-index: 2;
                        animation: slideInUp 0.6s ease-out;
                      }
                      .subscription-btn {
                        background: rgba(255, 255, 255, 0.95);
                        color: var(--color-primary) !important;
                        border: none;
                        border-radius: 50px;
                        padding: 12px 30px;
                        font-weight: 600;
                        transition: all 0.3s ease;
                        box-shadow: 0 4px 20px rgba(0, 0, 0, 0.12);
                      }
                      .subscription-btn:hover {
                        background: #ffffff;
                        transform: translateY(-2px);
                        box-shadow: 0 8px 30px rgba(0, 0, 0, 0.20);
                      }
                      .subscription-modal-content .text-success {
                        color: rgba(255, 255, 255, 0.92) !important;
                      }
                      .feature-item {
                        display: flex;
                        align-items: center;
                        margin-bottom: 12px;
                        animation: slideInUp 0.6s ease-out;
                        animation-fill-mode: both;
                      }
                      .feature-item:nth-child(1) { animation-delay: 0.1s; }
                      .feature-item:nth-child(2) { animation-delay: 0.2s; }
                      .feature-item:nth-child(3) { animation-delay: 0.3s; }
                      .feature-item:nth-child(4) { animation-delay: 0.4s; }
                    `}</style>

                    {/* Close button */}
                    <button
                      onClick={() => setShowPlanAlert(false)}
                      style={{
                        position: "absolute",
                        top: "14px",
                        right: "14px",
                        zIndex: 10,
                        background: "rgba(255,255,255,0.2)",
                        border: "none",
                        borderRadius: "50%",
                        width: "32px",
                        height: "32px",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        cursor: "pointer",
                        color: "white",
                        fontSize: "16px",
                        lineHeight: 1,
                        transition: "background 0.2s",
                      }}
                      onMouseEnter={(e) =>
                        ((e.currentTarget as HTMLButtonElement).style.background =
                          "rgba(255,255,255,0.35)")
                      }
                      onMouseLeave={(e) =>
                        ((e.currentTarget as HTMLButtonElement).style.background =
                          "rgba(255,255,255,0.2)")
                      }
                      aria-label="Close"
                    >
                      ✕
                    </button>

                    <div className="modal-content-inner p-6 text-center">
                      <div className="mb-4">
                        <div
                          className="d-inline-flex align-items-center justify-content-center bg-white bg-opacity-20 rounded-circle modal-icon"
                          style={{ width: "80px", height: "80px" }}
                        >
                          <i
                            className="fas fa-crown text-white"
                            style={{ fontSize: "2rem" }}
                          ></i>
                        </div>
                      </div>

                      <h3
                        className="fw-bold mb-3"
                        style={{ fontSize: "1.75rem" }}
                      >
                        Premium Access Required
                      </h3>

                      <p className="text-white text-opacity-90 mb-4 fs-5">
                        Access advanced PPC management tools, campaign
                        analytics, and Amazon advertising features
                      </p>

                      <div className="text-start mb-5">
                        <div className="feature-item">
                          <i className="fas fa-check-circle text-success me-3 fs-5"></i>
                          <span>Campaign Management & Analytics</span>
                        </div>
                        <div className="feature-item">
                          <i className="fas fa-check-circle text-success me-3 fs-5"></i>
                          <span>Keyword Research & Targeting</span>
                        </div>
                        <div className="feature-item">
                          <i className="fas fa-check-circle text-success me-3 fs-5"></i>
                          <span>Amazon SP-API Integration</span>
                        </div>
                        <div className="feature-item">
                          <i className="fas fa-check-circle text-success me-3 fs-5"></i>
                          <span>Advanced Reporting & Insights</span>
                        </div>
                      </div>

                      <button
                        className="btn subscription-btn text-white px-5 py-3 fw-bold"
                        onClick={() => {
                          setShowPlanAlert(false);
                          navigate("/subscription-plan");
                        }}
                      >
                        <i className="fas fa-rocket me-2"></i>
                        Choose Your Plan
                      </button>
                    </div>
                  </div>
                </Modal>
              )}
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
            </div>
            <Footer />
          </div>
        </div>
      )}
    </>
  );
};

export default PageIndex;
