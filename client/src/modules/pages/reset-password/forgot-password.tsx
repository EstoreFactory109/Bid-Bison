import { Input } from "antd";
import React, { useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification } from "../../../config";
import AuthShell from "../auth/lib/auth-shell";

type ForgotPasswordResponseData = {
  message?: string;
};

/** Forgot password: same frame and colours as Sign in / Sign up (AuthShell, auth-* classes). */
function Forgotpassword() {
  const navigate = useNavigate();
  const [email, setEmail] = useState("");
  const [loading, setLoading] = useState(false);
  const submit = async () => {
    setLoading(true);
    const response = await MakeApiCall<ForgotPasswordResponseData>("forgot-password", "post", {
      email: email,
    });
    if (response?.status) {
      DisplayNotification("success", "Success", response?.data?.message);
      setLoading(false);
      const staff = new URLSearchParams(window.location.search).get("staff") === "1";
      navigate(`/reset-password?email=${encodeURIComponent(email)}${staff ? "&staff=1" : ""}`);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };
  return (
    <AuthShell>
      <div className="d-flex flex-center flex-column flex-column-fluid px-lg-10 pb-15 pb-lg-10">
        <form
          className="form w-100"
          onSubmit={(e) => {
            e.preventDefault();
            if (email && !loading) submit();
          }}
        >
          <div className="text-center mb-10 auth-heading-wrap">
            <h1 className="tracking-in-expand-fwd text-gray-900 fw-bold fs-2x mb-3 auth-heading">
              Forgot your <span className="text-primary">password?</span>
            </h1>
            <div className="text-gray-500 fw-semibold fs-6 auth-subheading">
              Enter your registered email address, and we'll send you a code to reset your
              password, if your account exists.
            </div>
          </div>

          <div className="fv-row mb-8">
            <label className="form-label fw-semibold mb-1">Email</label>
            <Input
              type="email"
              placeholder="you@company.com"
              name="email"
              autoComplete="email"
              className="ant_common_input auth-input"
              style={{ height: "50px" }}
              value={email}
              onChange={(e) => setEmail(e.target.value)}
            />
          </div>

          <div className="d-grid mb-8">
            <button type="submit" disabled={!email || loading} className="btn h-50px auth-submit-btn">
              {loading ? (
                <span className="indicator-progress" style={{ display: "block" }}>
                  Please wait...
                  <span className="spinner-border spinner-border-sm align-middle ms-2" />
                </span>
              ) : (
                <span className="indicator-label">Send code</span>
              )}
            </button>
          </div>

          <div className="text-center fs-6 fw-semibold text-gray-500">
            Remembered it?{" "}
            <Link to="/sign-in" className="auth-link fw-bold">
              Sign in
            </Link>
          </div>
        </form>
      </div>
    </AuthShell>
  );
}

export default Forgotpassword;
