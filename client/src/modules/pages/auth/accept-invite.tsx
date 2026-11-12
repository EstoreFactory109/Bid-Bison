import { Input } from "antd";
import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification } from "../../../config";

const MIN_PASSWORD_LENGTH = 8;

type InviteInfo = { name: string; email: string };

/**
 * Account manager invitation: the link in the invite email lands here. The manager sets
 * a password, then signs in on the normal login page.
 */
function AcceptInvite() {
  const navigate = useNavigate();
  const token = new URLSearchParams(window.location.search).get("token") ?? "";
  const [invite, setInvite] = useState<InviteInfo | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);
  const [checking, setChecking] = useState(true);
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!token) {
      setLinkError("This invitation link is not valid.");
      setChecking(false);
      return;
    }
    (MakeApiCall(`account-manager/invite?token=${encodeURIComponent(token)}`, "get", null) as Promise<any>)
      .then((res) => {
        if (res?.status && res?.data?.data?.email) setInvite(res.data.data);
        else setLinkError(res?.message || "This invitation link is not valid.");
      })
      .catch(() => setLinkError("We could not check this invitation. Please try again."))
      .finally(() => setChecking(false));
  }, [token]);

  const tooShort = password.length > 0 && password.length < MIN_PASSWORD_LENGTH;
  const mismatch = confirmPassword.length > 0 && password !== confirmPassword;
  const canSubmit = password.length >= MIN_PASSWORD_LENGTH && password === confirmPassword && !saving;

  const submit = async () => {
    if (!canSubmit || !invite) return;
    setSaving(true);
    const res: any = await MakeApiCall("account-manager/invite/accept", "post", { token, password });
    setSaving(false);
    if (res?.status) {
      DisplayNotification("success", "Password set", "Your password is saved. Please sign in.");
      navigate(`/sign-in?email=${encodeURIComponent(invite.email)}`, { replace: true });
    } else {
      DisplayNotification("error", "Error", res?.message || "Could not set your password.");
    }
  };

  return (
    <div
      className="d-flex flex-column flex-column-fluid flex-lg-row bgi-size-cover bgi-attachment-fixed bgi-position-center bgi-no-repeat"
      style={{ height: "100%", backgroundImage: `url(/assets/media/login_bg_3.jpg)` }}
    >
      <div className="d-flex flex-column-fluid flex-lg-row-auto justify-content-center justify-content-lg-end p-12 p-lg-40 mx-auto position-relative">
        <div className="b1" />
        <div className="b2" />
        <div
          className="d-flex flex-column align-items-stretch flex-center rounded-4 w-md-600px p-20"
          style={{ backgroundColor: "#a3a3a3a3", backdropFilter: "blur(11px)", border: "2px solid #6c6c6c" }}
        >
          <div className="text-center">
            <img src="/assets/media/bidbison_logo.png" style={{ height: "150px" }} alt="Bid Bison" />
          </div>
          <div className="d-flex flex-center flex-column flex-column-fluid px-lg-10 pb-15 pb-lg-10">
            <div className="form w-100">
              <div className="text-center mb-12">
                <h1 className="text-gray-100 fw-bold fs-2x mb-3">
                  Set your <b className="fw-boldest">Password</b>
                </h1>
                {invite && (
                  <div className="text-gray-200 fw-semibold fs-6">
                    Welcome, {invite.name}. You have been invited as an Account Manager.
                    Choose a password for <b>{invite.email}</b>.
                  </div>
                )}
              </div>

              {checking ? (
                <div className="text-center py-10">
                  <span className="spinner-border text-white" role="status" />
                </div>
              ) : linkError ? (
                <div className="text-center">
                  <div className="text-white fw-semibold fs-5 mb-8">{linkError}</div>
                  <Link to="/sign-in" className="btn btn-primary h-50px px-10 d-inline-flex align-items-center">
                    Go to sign in
                  </Link>
                </div>
              ) : (
                <>
                  <div className="fv-row mb-2">
                    <Input.Password
                      className="ant_common_input"
                      size="large"
                      autoComplete="new-password"
                      placeholder={`New password (at least ${MIN_PASSWORD_LENGTH} characters)`}
                      value={password}
                      onChange={(e) => setPassword(e.target.value)}
                    />
                  </div>
                  <div className="text-danger fs-7 mb-6" style={{ minHeight: 18 }}>
                    {tooShort ? `Use at least ${MIN_PASSWORD_LENGTH} characters.` : ""}
                  </div>
                  <div className="fv-row mb-2">
                    <Input.Password
                      className="ant_common_input"
                      size="large"
                      autoComplete="new-password"
                      placeholder="Confirm password"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      onPressEnter={submit}
                    />
                  </div>
                  <div className="text-danger fs-7 mb-6" style={{ minHeight: 18 }}>
                    {mismatch ? "Passwords do not match." : ""}
                  </div>
                  <div className="d-grid mb-10">
                    <button disabled={!canSubmit} className="btn btn-primary h-50px" onClick={submit}>
                      {saving ? (
                        <span className="indicator-progress" style={{ display: "block" }}>
                          Please wait...
                          <span className="spinner-border spinner-border-sm align-middle ms-2" />
                        </span>
                      ) : (
                        <span className="indicator-label">Set password</span>
                      )}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export default AcceptInvite;
