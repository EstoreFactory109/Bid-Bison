import { Input } from "antd";
import React, { useState } from "react";
import { Link, Navigate, useLocation, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification, urlDecode } from "../../../config";
import AuthShell from "../auth/lib/auth-shell";

/** Set a new password with the emailed code: same frame and colours as Sign in / Sign up. */
function Resetpassword() {
  const location = useLocation();
  const navigate = useNavigate();
  const [otp, set_otp] = useState("");
  const [password, set_password] = useState("");
  const [confirm_password, set_confirm_password] = useState("");
  const [loading, setLoading] = useState(false);

  const submit = async () => {
    if (password !== confirm_password) {
      DisplayNotification("error", "Error", "Passwords do not match");
      return;
    }
    const state = urlDecode(location);
    setLoading(true);
    const response = await MakeApiCall("reset-password", "put", {
      email: state.email,
      otp: otp.trim(),
      new_password: password,
    });
    if (response?.status) {
      DisplayNotification("success", "Success", response?.data?.message);
      setLoading(false);
      const staff = new URLSearchParams(window.location.search).get("staff") === "1";
      navigate(staff ? "/sign-in?staff=1" : "/sign-in");
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  if (!urlDecode(location)?.email) {
    return <Navigate to={"/sign-in"} />;
  }

  const ready = !!otp && !!password && !!confirm_password;
  return (
    <AuthShell>
      <div className="d-flex flex-center flex-column flex-column-fluid px-lg-10 pb-15 pb-lg-10">
        <form
          className="form w-100"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !loading) submit();
          }}
        >
          <div className="text-center mb-10 auth-heading-wrap">
            <h1 className="tracking-in-expand-fwd text-gray-900 fw-bold fs-2x mb-3 auth-heading">
              Set a new <span className="text-primary">password</span>
            </h1>
            <div className="text-gray-500 fw-semibold fs-6 auth-subheading">
              Enter the code we emailed you and choose a new password.
            </div>
          </div>

          <div className="fv-row mb-6">
            <label className="form-label fw-semibold mb-1">Code from your email</label>
            <Input
              className="ant_common_input auth-input"
              style={{ height: "50px" }}
              placeholder="Code"
              autoComplete="one-time-code"
              value={otp}
              onChange={(e) => set_otp(e.target.value)}
            />
          </div>
          <div className="fv-row mb-6">
            <label className="form-label fw-semibold mb-1">New password</label>
            <Input.Password
              className="ant_common_input auth-input"
              style={{ height: "50px" }}
              autoComplete="new-password"
              placeholder="New password"
              value={password}
              onChange={(e) => set_password(e.target.value)}
            />
          </div>
          <div className="fv-row mb-8">
            <label className="form-label fw-semibold mb-1">Confirm password</label>
            <Input.Password
              className="ant_common_input auth-input"
              style={{ height: "50px" }}
              placeholder="Confirm password"
              autoComplete="new-password"
              value={confirm_password}
              onChange={(e) => set_confirm_password(e.target.value)}
            />
          </div>

          <div className="d-grid mb-8">
            <button type="submit" disabled={!ready || loading} className="btn h-50px auth-submit-btn">
              {loading ? (
                <span className="indicator-progress" style={{ display: "block" }}>
                  Please wait...
                  <span className="spinner-border spinner-border-sm align-middle ms-2" />
                </span>
              ) : (
                <span className="indicator-label">Save new password</span>
              )}
            </button>
          </div>

          <div className="text-center fs-6 fw-semibold text-gray-500">
            Have an account with us?{" "}
            <Link to="/sign-in" className="auth-link fw-bold">
              Sign in
            </Link>
          </div>
        </form>
      </div>
    </AuthShell>
  );
}

export default Resetpassword;
