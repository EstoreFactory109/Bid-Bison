import { useContext, useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { GlobalContext } from "../../../commonContext";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification, safeJsonParse } from "../../../config";
import { Alert, Input, Select } from "antd";
import { hasAuthToken, setAuthToken, setSubUserToken } from "../../../core/auth/tokenStorage";
import { capturePlanFromUrl, withPendingPlan } from "../../../core/auth/planSelection";

// Derives a display name from the email local-part at submit time (e.g.
// "john.smith@x.com" -> "John smith") since the signup form no longer collects
// a name field — the backend still requires a non-empty `name`, but the user
// never sees or edits this value. Real name collection can happen later via
// the profile page if the user wants to change it.
function deriveNameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? "";
  const cleaned = local.replace(/[._-]+/g, " ").trim();
  if (!cleaned) return "New User";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

type VerifyUserStored = {
  id?: string;
  name?: string;
  email?: string;
  contact_no?: string;
};

type VerifyOtpResponseData = {
  message?: string;
};

const EMAIL_RE = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;

function SignUp() {
  const navigate = useNavigate();
  const contextValue = useContext(GlobalContext);
  const [loading, setLoading] = useState(false);
  const [redirect, setRedirect] = useState(false);
  const [emailError, setEmailError] = useState("");
  const [password, set_password] = useState("");
  const [userID, setUserID] = useState("");
  const [isShowOTP, setIsShowOTP] = useState(false);
  const [verifyUserData, setVerifyUserData] = useState<VerifyUserStored>({});
  const [optValue, setOtpValue] = useState("");
  const [allCountry, setAllCountry] = useState<any[]>([]);
  const [countriesLoading, setCountriesLoading] = useState(true);
  const [countryCode, setCountryCode] = useState<string | null>(null);
  const [userInfo, setUserInfo] = useState({
    email: "",
    contact_no: "",
  });
  const [resendLoading, setResendLoading] = useState(false);
  const [resendCooldown, setResendCooldown] = useState(0);

  // Capture a package pre-selected from the marketing site's "Buy Now" link
  // (`/sign-up?plan=growth`) before anything else runs. It is stashed in
  // sessionStorage, which — unlike localStorage — survives the
  // `localStorage.clear()` on the auto-login path below, and is acted on at the
  // plan step of the onboarding wizard.
  useEffect(() => {
    capturePlanFromUrl();
  }, []);

  useEffect(() => {
    const raw = localStorage.getItem("verify_user");
    if (raw) {
      const data = safeJsonParse(raw, {}) as VerifyUserStored;
      setVerifyUserData(data);
      setUserInfo({
        email: data?.email ?? "",
        contact_no: data?.contact_no ?? "",
      });
      setUserID(data?.id ?? "");
    }
    // Serve from cache immediately so the dropdown is populated without waiting
    const cached = localStorage.getItem("countries_cache");
    if (cached) {
      try {
        const list = JSON.parse(cached);
        if (Array.isArray(list) && list.length > 0) {
          setAllCountry(list);
          setCountriesLoading(false);
        }
      } catch {}
    }
    // Always refresh in background and update the cache
    MakeApiCall("countries", "get", null, false).then((res: any) => {
      setCountriesLoading(false);
      if (res?.status) {
        const list = (res.data as any)?.countries;
        if (Array.isArray(list) && list.length > 0) {
          setAllCountry(list);
          localStorage.setItem("countries_cache", JSON.stringify(list));
        }
      }
    });
  }, []);

  const submit = async () => {
    setLoading(true);
    const trimmedPhone = (userInfo.contact_no ?? "").trim();
    const selectedCountry = allCountry.find((c: any) => c?.code === countryCode);
    const mergedContactNo = selectedCountry?.phone_code && trimmedPhone
      ? (trimmedPhone.startsWith(`+${selectedCountry.phone_code}`)
          ? trimmedPhone
          : `+${selectedCountry.phone_code} ${trimmedPhone}`)
      : trimmedPhone;
    const response = await MakeApiCall("sign-up", "post", {
      name: deriveNameFromEmail(userInfo.email),
      email: userInfo.email,
      contact_no: mergedContactNo,
      password: password,
      country_code: countryCode,
    });
    if (response?.status) {
      setIsShowOTP(true);
      setVerifyUserData({ email: userInfo.email });
      setLoading(false);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const VerifyUserOTP = async () => {
    setLoading(true);
    const emailVal = userInfo.email || verifyUserData?.email || "";
    const verifyRes = await MakeApiCall<VerifyOtpResponseData>("verify-otp", "post", {
      email: emailVal,
      otp: optValue.trim(),
      purpose: "signup",
    });
    if (!verifyRes?.status) {
      setLoading(false);
      DisplayNotification("error", "Error", verifyRes?.message);
      return;
    }
    // Auto-login if we have the password (not available when redirected from login page)
    if (password) {
      const loginRes = await MakeApiCall("login", "post", { email: emailVal, password });
      if ((loginRes as any)?.status) {
        localStorage.clear();
        const ud = (loginRes as any)?.data?.user_data ?? {};
        contextValue?.updateCommonGlobalVal({
          isAdmin: 0,
          user_data: JSON.stringify(ud),
          user_type: ud?.user_type,
          primary_marketplace: ud?.default_marketplace || null,
          selected_sub_user: ud?.sub_user?.name || null,
        });
        localStorage.setItem("isAdmin", "0");
        localStorage.setItem("primary_marketplace", ud?.default_marketplace || null);
        localStorage.setItem("user_data", JSON.stringify(ud));
        localStorage.setItem("user_type", String(ud?.user_type ?? ""));
        localStorage.setItem("selected_sub_user", ud?.sub_user?.name || null);
        setAuthToken((loginRes as any)?.data?.auth_token);
        setSubUserToken(ud?.sub_user?.auth_token);
        setLoading(false);
        setRedirect(true);
        return;
      }
    }
    // Fallback: no password or login failed — go to sign-in
    localStorage.clear();
    DisplayNotification("success", "Success", verifyRes?.data?.message ?? "Email verified! Please sign in.");
    setLoading(false);
    navigate("/sign-in");
  };

  const onChange = (text) => {
    setOtpValue(text);
  };

  useEffect(() => {
    if (resendCooldown <= 0) return;
    const t = setTimeout(() => setResendCooldown((c) => c - 1), 1000);
    return () => clearTimeout(t);
  }, [resendCooldown]);

  const handleResendOtp = async () => {
    const emailVal = userInfo.email || verifyUserData?.email || "";
    if (!emailVal) return;
    setResendLoading(true);
    const res = await MakeApiCall("send-otp", "post", { email: emailVal });
    setResendLoading(false);
    if ((res as any)?.status) {
      DisplayNotification("success", "Code Sent", "A new verification code has been sent to your email.");
      setResendCooldown(60);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message ?? "Failed to resend code.");
    }
  };

  const sharedProps = {
    onChange,
  };

  const isOtpStep = Object.entries(verifyUserData).length > 0;
  const isSubmitDisabled = loading || (
    isOtpStep
      ? !optValue.trim()
      : !countryCode ||
        !userInfo.contact_no.trim() ||
        !userInfo.email.trim() ||
        !EMAIL_RE.test(userInfo.email) ||
        !password
  );

  if (hasAuthToken() || redirect) {
    return (
      <Navigate
        to={
          localStorage.getItem("user_type") === "1" ? `/manage-user` : "/dashboard"
        }
      />
    );
  }

  return (
    <>
      <div
        className="d-flex flex-column flex-column-fluid flex-lg-row bgi-size-cover bgi-attachment-fixed bgi-position-center bgi-no-repeat auth-shell"
        style={{
          minHeight: "100vh",
          overflowY: "hidden",
          backgroundImage: `url(/assets/media/bg.jpg)`,
        }}
      >
        <div className="d-flex flex-column-fluid flex-lg-row-auto justify-content-center justify-content-lg-end p-12 p-lg-40 mx-auto position-relative">
          <div className="b1" />
          <div className="b2" />

          <div
            className="d-flex flex-column align-items-stretch flex-center rounded-4 w-md-600px p-20 auth-card auth-card-signup"
          >
            <div className=" text-center">
              <img
                src="/assets/media/bidbison_logo.png"
                style={{ height: "120px" }}
                alt=""
              />
            </div>
            <div className="d-flex flex-center flex-column flex-column-fluid px-lg-10 pb-15 pb-lg-10">
              <form
                className="form w-100"
                onSubmit={(e) => {
                  e.preventDefault();
                  if (loading) return;
                  if (Object.entries(verifyUserData)?.length > 0) {
                    if (optValue?.trim()) VerifyUserOTP();
                    return;
                  }
                  if (!userInfo.email || !EMAIL_RE.test(userInfo.email)) {
                    setEmailError("Enter a valid email address");
                    return;
                  }
                  submit();
                }}
              >
                <div className="text-center mb-8 auth-heading-wrap">
                  <h1 className="tracking-in-expand-fwd text-gray-900 fw-bold fs-2x mb-3 auth-heading">
                    Welcome in <span className="text-primary">Bid Bison</span>
                  </h1>

                  <div className="text-gray-500 fw-semibold fs-6 auth-subheading">
                    Please enter your account details.
                  </div>
                </div>
                <div className="row mb-5">
                  <div className="col-12">
                    <Alert
                      message={
                        Object.entries(verifyUserData)?.length > 0
                          ? "Please check your email and verify your verification code"
                          : "Please check your email and verify your verification code  after completing your registration."
                      }
                      type="warning"
                      closable={false}
                      className="mb-5"
                    />
                  </div>
                </div>

                {Object.entries(verifyUserData)?.length === 0 && (
                  <div className="row mb-5">
                    <div className="col-12">
                      <Alert
                        message="Read-only access. Revoke anytime. No suspension risk."
                        type="info"
                        showIcon
                        closable={false}
                        className="mb-5"
                      />
                    </div>
                  </div>
                )}

                <div className="row g-5 mb-5 align-items-center">
                  <div className="col-md-12 fv-row">
                    {Object.entries(verifyUserData)?.length === 0 && (
                      <label className="form-label fw-semibold mb-1">
                        Phone Number <span className="text-danger">*</span>
                      </label>
                    )}
                    <div className="d-flex gap-2" style={{ height: '50px' }}>
                      <Select
                        showSearch
                        size="large"
                        loading={countriesLoading}
                        placeholder="+Code"
                        disabled={Object.entries(verifyUserData)?.length > 0}
                        className="ant_common_input auth-input"
                        style={{ width: "145px", flexShrink: 0, height: '50px' }}
                        value={countryCode}
                        filterOption={(input, option: any) =>
                          `${option?.phone_code ?? ""} ${option?.name ?? ""} ${option?.value ?? ""}`
                            .toLowerCase()
                            .includes(input.toLowerCase())
                        }
                        options={allCountry.map((d: any) => ({
                          value: d?.code,
                          phone_code: d?.phone_code,
                          name: d?.name,
                          label: `+${d?.phone_code} ${d?.name}`,
                        }))}
                        labelRender={(props: any) => {
                          const c = allCountry.find((d: any) => d?.code === props.value);
                          if (!c) return props.label ?? "+Code";
                          return (
                            <span style={{ display: "inline-flex", alignItems: "center", gap: "6px", lineHeight: 1, whiteSpace: "nowrap", verticalAlign: "middle" }}>
                              <img
                                src={`https://flagcdn.com/w20/${(c.code as string).toLowerCase()}.png`}
                                alt=""
                                style={{ width: "18px", height: "13px", objectFit: "cover", flexShrink: 0, display: "block" }}
                              />
                              +{c.phone_code}
                            </span>
                          );
                        }}
                        optionRender={(option: any) => (
                          <span style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                            <img
                              src={`https://flagcdn.com/w20/${(option.data?.value as string ?? "").toLowerCase()}.png`}
                              style={{ width: "18px", height: "13px", objectFit: "cover" }}
                            />
                            <span>+{option.data?.phone_code}</span>
                            <span style={{ color: "#888", fontSize: "12px" }}>{option.data?.name}</span>
                          </span>
                        )}
                        onChange={(val) => setCountryCode(val)}
                      />
                      <Input
                        disabled={Object.entries(verifyUserData)?.length > 0}
                        className="ant_common_input auth-input"
                        placeholder="Phone number"
                        size="large"
                        style={{ flex: 1, height: '50px' }}
                        value={userInfo?.contact_no}
                        onChange={(e) => {
                          setUserInfo({ ...userInfo, contact_no: e.target.value });
                        }}
                      />
                    </div>
                  </div>
                  <div className="col-md-12 fv-row">
                    {Object.entries(verifyUserData)?.length === 0 && (
                      <label className="form-label fw-semibold mb-1">
                        Email Address <span className="text-danger">*</span>
                      </label>
                    )}
                    <Input
                      type="text"
                      disabled={Object.entries(verifyUserData)?.length > 0}
                      className="ant_common_input auth-input"
                      placeholder="Email"
                      size="large"
                      style={{ height: '50px' }}
                      value={userInfo?.email}
                      onChange={(e) => {
                        const val = e.target.value.trim();
                        setUserInfo({ ...userInfo, email: val });
                        setEmailError(val && !EMAIL_RE.test(val) ? "Enter a valid email address" : "");
                      }}
                    />
                    {emailError && Object.entries(verifyUserData)?.length === 0 && (
                      <div className="text-danger fs-7 mt-1">{emailError}</div>
                    )}
                  </div>
                  {Object.entries(verifyUserData)?.length === 0 && (
                    <div className="col-md-12 fv-row">
                      <label className="form-label fw-semibold mb-1">
                        Password <span className="text-danger">*</span>
                      </label>
                      <Input.Password
                        className="ant_common_input auth-input"
                        disabled={isShowOTP}
                        placeholder="Password"
                        size="large"
                        style={{ height: '50px' }}
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => {
                          set_password(e.target.value);
                        }}
                      />
                    </div>
                  )}

                  {Object.entries(verifyUserData)?.length > 0 && (
                    <>
                      {" "}
                      <div className="mt-10 d-grid">
                        <Input.OTP variant="filled" autoFocus {...sharedProps} />
                      </div>
                      <div className="text-center mt-4">
                        {resendCooldown > 0 ? (
                          <span style={{ fontSize: 13, color: 'var(--color-text-muted, #9AA4B2)' }}>
                            Resend code in {resendCooldown}s
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={handleResendOtp}
                            disabled={resendLoading}
                            style={{
                              background: 'none',
                              border:     'none',
                              padding:    0,
                              cursor:     resendLoading ? 'not-allowed' : 'pointer',
                              fontSize:   13,
                              color:      'var(--color-primary, #E5484D)',
                              fontWeight: 600,
                              opacity:    resendLoading ? 0.6 : 1,
                            }}
                          >
                            {resendLoading ? 'Sending…' : "Didn't receive a code? Resend"}
                          </button>
                        )}
                      </div>
                      <div className="d-grid mt-10">
                        <button
                          type="submit"
                          className="btn h-50px auth-submit-btn"
                          disabled={isSubmitDisabled}
                          style={{ opacity: isSubmitDisabled ? 0.6 : 1 }}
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
                            <span className="indicator-label">Verify Code</span>
                          )}
                        </button>
                      </div>
                    </>
                  )}

                  {Object.entries(verifyUserData)?.length === 0 && (
                    <>
                      <div className="col-12">
                        <p className="text-muted fs-7 mb-0 mt-2">
                          <span className="text-danger fw-bold">*</span> All fields are required
                        </p>
                      </div>
                      <div className="d-grid mt-4">
                        <button
                          type="submit"
                          className="btn h-50px auth-submit-btn"
                          disabled={isSubmitDisabled}
                          style={{ opacity: isSubmitDisabled ? 0.6 : 1 }}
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
                            <span className="indicator-label">Sign Up</span>
                          )}
                        </button>
                      </div>
                    </>
                  )}
                </div>

                {/* -------------------------------------------------------------------------- Old Code */}
              </form>
            </div>
            <div className="d-flex flex-stack px-lg-10 justify-content-center ">
              <div className="text-gray-500 text-center fw-semibold fs-5 auth-footer-text">
                Already have an account ?
                {/* Carry any pre-selected package across, so a returning
                    visitor who came from a "Buy Now" link doesn't lose it. */}
                <Link to={withPendingPlan("/sign-in")} className="auth-link">
                  <span className="text-primary fw-bold ms-1">Sign In</span>
                </Link>
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

export default SignUp;
