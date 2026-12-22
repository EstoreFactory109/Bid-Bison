import React, { useContext, useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { GlobalContext } from "../../../commonContext";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification } from "../../../config";
import AuthShell from "./lib/auth-shell";
import { BrandSplash } from "../style";
import { Input } from "antd";
import { setAuthToken, setSubUserToken, hasAuthToken } from "../../../core/auth/tokenStorage";
import { isSetupIncomplete } from "../../../core/auth/setupStatus";
import { safeLandingPath } from "../../../core/auth/subscriptionAccess";
import { consumeReturnTo, takeReturnToIf } from "../../../core/auth/returnTo";
import {
  capturePlanFromUrl,
  peekPendingPlan,
  withPendingPlan,
} from "../../../core/auth/planSelection";
import { homePathForUserType, isAccountManagerUserType } from "../../../core/auth/userTypes";
import { esfPageUrl, exchangeEsfSession, goToEsfSignIn, isEsfLoginEnabled, storeEsfSession } from "../../../core/auth/esfSession";

// Common login: sellers sign in on eStore Factory. Bid Bison staff (admins, account managers) keep this form at /sign-in?staff=1.
const staffForm = () => new URLSearchParams(window.location.search).get("staff") === "1";

type AuthUserData = {
  migration_status?: number;
  core_migration_status?: number;
  user_type?: number;
  default_marketplace?: string | null;
  sub_user?: { name?: string; auth_token?: string };
};

type LoginResponseData = {
  auth_token?: string;
  user_data?: AuthUserData;
};

function Login() {
   const navigate = useNavigate();
  const contextValue = useContext(GlobalContext);
  const [redirect, setRedirect] = useState(false);
  const [loading, setLoading] = useState(false);
  const [emailError, setEmailError] = useState("");
  // `?email=` prefills the address (the account manager invite page sends people here).
  const [userInfo, setUserInfo] = useState(() => ({
    email: new URLSearchParams(window.location.search).get("email") ?? "",
    password: "",
  }));

  const EMAIL_RE = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;

  // A returning visitor can arrive here from a marketing-site "Buy Now" link
  // (directly, or via the signup page's Sign In link). Stash the package before
  // login, since the successful-login path calls localStorage.clear().
  useEffect(() => {
    capturePlanFromUrl();
  }, []);

  // "checking": trading the eStore Factory cookie; "setting-up": eStore Factory has not created the Bid Bison account yet.
  const [esfState, setEsfState] = useState<"off" | "checking" | "setting-up">(() =>
    isEsfLoginEnabled() && !staffForm() && !hasAuthToken() ? "checking" : "off"
  );
  useEffect(() => {
    if (esfState !== "checking") return;
    let active = true;
    exchangeEsfSession().then((result) => {
      if (!active) return;
      if (result.ok) {
        localStorage.clear();
        storeEsfSession(result);
        SetUserInformation(contextValue, result as unknown as LoginResponseData);
        // An agency signed in on eStore Factory lands on its clients, as after the form.
        if (String(localStorage.getItem("user_type")) === "2") GetSubUserList();
        else checkOnboardingAndRedirect();
        return;
      }
      if (result.code === "ESF_NOT_PROVISIONED") setEsfState("setting-up");
      else if (result.status === 401) goToEsfSignIn();
      else {
        // eStore Factory could not be reached (or is not set up here): say so, keep the form for staff.
        setEsfState("off");
        DisplayNotification("error", "Error", result.message || "Could not reach eStore Factory to sign you in. Please try again.");
      }
    });
    return () => {
      active = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [esfState]);

  const checkOnboardingAndRedirect = async () => {
    // Admin users skip the onboarding check
    if (localStorage.getItem("user_type") === "1") {
      navigate("/manage-user");
      return;
    }
    // Account managers land on the accounts assigned to them.
    if (isAccountManagerUserType(localStorage.getItem("user_type"))) {
      navigate("/my-accounts");
      return;
    }
    // Admin impersonation via switch-user skips onboarding
    if (localStorage.getItem("isAdmin") === "1") {
      sessionStorage.setItem("onboarding_credentials_ok", "1");
      setRedirect(true);
      return;
    }
    try {
      const res = await MakeApiCall<{ spConnected: boolean; adsConnected: boolean }>(
        "onboarding/status",
        "get",
        null,
        true
      );
      // MakeApiCall wraps httpClient which wraps axios: server JSON is at res.data
      // Backend envelope: { status: bool, data: { spConnected, adsConnected } }
      const backendConfirmed = res?.status === true && (res?.data as any)?.status === true;
      const spOk = (res?.data as any)?.data?.spConnected;
      const adsOk = (res?.data as any)?.data?.adsConnected;

      if (backendConfirmed && spOk && adsOk) {
        sessionStorage.setItem("onboarding_credentials_ok", "1");
        // Already onboarded, but they arrived on a "Buy Now" link — send them to
        // billing, which acts on the pending package. Landing on the dashboard
        // instead would leave the selection sitting unused until they happened
        // to visit billing on their own.
        if (peekPendingPlan()) {
          navigate("/subscription-plan");
          return;
        }
        // Signed in from a deep link (an email CTA): go where they were heading.
        const returnTo = consumeReturnTo();
        if (returnTo) {
          navigate(returnTo);
          return;
        }
        setRedirect(true);
      } else if (backendConfirmed) {
        // Backend explicitly confirmed credentials are missing
        navigate("/onboarding-user");
      } else {
        // API or backend error — fail open, but never onto a locked page. A seller
        // with no live subscription (every new signup while the collect-card
        // toggle is ON) would otherwise be shown "Choose a Plan" instead of
        // onboarding, purely because the status probe could not answer.
        failOpen();
      }
    } catch {
      // Network error — same reasoning as above.
      failOpen();
    }
  };

  /**
   * Redirect used when `GET /onboarding/status` cannot tell us whether this
   * account is connected. See safeLandingPath: for a subscription-blocked session
   * the usual home path is the lockout screen, so onboarding is the safe landing.
   */
  const failOpen = () => {
    const homePath =
      localStorage.getItem("user_type") === "2" ? "/user-accounts" : "/dashboard";
    const target = safeLandingPath(homePath);
    if (target === homePath) {
      setRedirect(true);
      return;
    }
    navigate(target);
  };

  const submit = async () => {
    setLoading(true);
    const response = await MakeApiCall<LoginResponseData>("login", "post", {
      ...userInfo,
    });
    if (response?.status) {
      localStorage.clear();
      SetUserInformation(contextValue, response?.data);
      setLoading(false);
      // Came from an email's Unsubscribe link: finish that first, whatever else is pending.
      const unsubscribe = takeReturnToIf(["/unsubscribe"]);
      if (unsubscribe) {
        navigate(unsubscribe);
        return;
      }
      if (isSetupIncomplete(response?.data?.user_data)) {
        navigate("/account-setup");
        return;
      }
      // No delay before this. Everything the next call depends on — the auth cookie
      // (setAuthToken → safeCookie.set) and the localStorage keys — is written
      // synchronously by SetUserInformation above, so the 800ms wait that used to
      // sit here bought nothing and was charged to every single login.
      if (response?.data?.user_data?.user_type == 2) {
        GetSubUserList();
      } else {
        checkOnboardingAndRedirect();
      }
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message || "Invalid email or password.");
      if (response?.message === "Email is not verified") {
        localStorage.setItem("verify_user", JSON.stringify({ email: userInfo.email }));
        navigate("/sign-up");
      }
    }
  };

  const GetSubUserList = async () => {
    // Temporarily set token_type to "main_token" so this fetch uses the agency's
    // own token (not a potentially absent sub_user_token).
    localStorage.setItem("token_type", "main_token");
    const response = await MakeApiCall<unknown[]>(
      `user/get-all-sub-user`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      if (Array.isArray(response?.data) && response.data.length > 0) {
        // Agency has sub-users: switch to sub_user_token for subsequent data calls.
        localStorage.setItem("token_type", "");
        localStorage.setItem("sub_user_list", JSON.stringify(response?.data));
        contextValue?.updateCommonUserListVal({
          user_list: JSON.stringify(response?.data),
        });
      } else {
        // Agency has no sub-users: keep token_type as "main_token" so the main
        // token is used for all subsequent API calls instead of a missing sub token.
        localStorage.removeItem("sub_user_list");
      }
      setRedirect(true);
    } else {
      // On error, preserve "main_token" so retry attempts don't lose authentication.
      // (token_type was set to "main_token" above and we intentionally leave it there)
      DisplayNotification("error", "Error", response?.message);
    }
  };

  if (hasAuthToken() || redirect) {
    return (
      <Navigate
        to={homePathForUserType(localStorage.getItem("user_type"))}
      />
    );
  }
  const SetUserInformation = (
    contextValue: React.ContextType<typeof GlobalContext>,
    response: LoginResponseData
  ) => {
    contextValue?.updateCommonGlobalVal({
      isAdmin: 0,
      user_data: JSON.stringify(response?.user_data),
      user_type: response?.user_data?.user_type,
      primary_marketplace: response?.user_data?.default_marketplace || null,
      selected_sub_user: response?.user_data?.sub_user?.name || null,
    });
    localStorage.setItem("isAdmin", "0");
    localStorage.setItem(
      "primary_marketplace",
      response?.user_data?.default_marketplace || null
    );
    localStorage.setItem("user_data", JSON.stringify(response?.user_data));
    setAuthToken(response?.auth_token);                          // → cookie
    setSubUserToken(response?.user_data?.sub_user?.auth_token);  // → cookie
    localStorage.setItem(
      "user_type",
      String(response?.user_data?.user_type ?? "")
    );
    localStorage.setItem(
      "selected_sub_user",
      response?.user_data?.sub_user?.name || null
    );
  };

  // Opened from eStore Factory: the same splash the app shows while it loads, from this check (and its hand-off to
  // eStore Factory's sign-in) all the way into the app, so it never looks like a jump to another site.
  if (esfState === "checking") return <BrandSplash />;
  if (esfState !== "off") {
    return (
      <AuthShell>
        <div className="d-flex flex-center flex-column flex-column-fluid px-lg-10 pb-15 pb-lg-10 text-center">
          <>
              <h1 className="text-gray-900 fw-bold fs-2x mb-3 auth-heading">Your account is being set up</h1>
              <div className="text-gray-600 fw-semibold fs-6 mb-6">
                This takes a minute after you choose your plan. Open Bid Bison again from eStore Factory.
              </div>
              <a className="btn btn-primary" href={esfPageUrl("sign-in")}>Back to eStore Factory</a>
          </>
        </div>
      </AuthShell>
    );
  }

  return (
    <>
      <AuthShell>
            <div className="d-flex flex-center flex-column flex-column-fluid px-lg-10 pb-15 pb-lg-10">
              <form
                className="form w-100"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (!userInfo?.email || !userInfo?.password || loading) return;
                  submit();
                }}
              >
                <div className="text-center mb-12 auth-heading-wrap">
                  <h1 className="tracking-in-expand-fwd text-gray-900 fw-bold fs-2x mb-3 auth-heading">
                    Welcome in <span className="text-primary">Bid Bison</span>
                  </h1>

                  <div className="text-gray-500 fw-semibold fs-6 auth-subheading">
                    Please enter your account details.
                  </div>
                </div>

                <div className="fv-row mb-8">
                  <Input
                    type="text"
                    placeholder="Email"
                    name="email"
                    autoComplete="off"
                    value={userInfo.email}
                    className="form-control h-60px bg-transparent auth-input"
                    onChange={(e) => {
                      const val = e.target.value.trim();
                      setUserInfo({ ...userInfo, email: val });
                      setEmailError(val && !EMAIL_RE.test(val) ? "Enter a valid email address" : "");
                    }}
                  />
                  {emailError && (
                    <div className="text-danger fs-7 mt-1">{emailError}</div>
                  )}
                </div>

                <div className="fv-row mb-3">
                  <Input.Password
                    id="password"
                    placeholder="Password"
                    name="password"
                    size="large"
                    autoComplete="off"
                    value={userInfo.password}
                    className="ant_common_input auth-input h-60px bg-transparent"
                    onChange={(e) => {
                      setUserInfo({ ...userInfo, password: e.target.value });
                    }}
                  />
                </div>

                <div className="d-flex flex-center mt-5 flex-wrap gap-3 fs-5 fw-semibold mb-8">
                  <Link to="/forgot-password" className="text-gray-500 auth-link">
                    Forgot Password ?
                  </Link>
                </div>

                <div className="d-grid mb-10">
                  <button
                    type="submit"
                    disabled={!userInfo?.email || !userInfo?.password || !!emailError}
                    className="btn h-50px auth-submit-btn"
                  >
                    {loading ? (
                      <span
                        className="indicator-progress"
                        style={{ display: "block" }}
                      >
                        Please wait...
                        <span className="spinner-border spinner-border-sm align-middle ms-2" />
                      </span>
                    ) : (
                      <span className="indicator-label">Sign In</span>
                    )}
                  </button>
                </div>
              </form>
            </div>

            <div className="d-flex flex-stack px-lg-10 justify-content-center ">
              <div className="text-gray-500 text-center fw-semibold fs-5 auth-footer-text">
                Not a Member yet ?
                <Link to={withPendingPlan("/sign-up")} className="auth-link">
                  <span className="text-primary fw-bold ms-1">Sign Up</span>
                </Link>
              </div>
            </div>
      </AuthShell>
    </>
  );
}

export default Login;
