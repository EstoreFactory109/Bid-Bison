import React, { useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification, safeJsonParse } from "../../../config";
import { Alert, Input } from "antd";
import { hasAuthToken } from "../../../core/auth/tokenStorage";

type VerifyUserStored = {
  id?: string;
  name?: string;
  email?: string;
  contact_no?: string;
};

type VerifyOtpResponseData = {
  message?: string;
};

function SignUp() {
  const navigate = useNavigate();
  const [loading, setLoading] = useState(false);
  const [password, set_password] = useState("");
  const [userID, setUserID] = useState("");
  const [isShowOTP, setIsShowOTP] = useState(false);
  const [verifyUserData, setVerifyUserData] = useState<VerifyUserStored>({});
  const [optValue, setOtpValue] = useState("");
  const [userInfo, setUserInfo] = useState({
    name: "",
    email: "",
    contact_no: "",
  });

  useEffect(() => {
    const raw = localStorage.getItem("verify_user");
    if (raw) {
      const data = safeJsonParse(raw, {}) as VerifyUserStored;
      setVerifyUserData(data);
      setUserInfo({
        name: data?.name ?? "",
        email: data?.email ?? "",
        contact_no: data?.contact_no ?? "",
      });
      setUserID(data?.id ?? "");
    }
  }, []);

  const submit = async () => {
    setLoading(true);
    const response = await MakeApiCall("sign-up", "post", {
      ...userInfo,
      password: password,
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
    const response = await MakeApiCall<VerifyOtpResponseData>("verify-otp", "post", {
      email: userInfo.email || verifyUserData?.email,
      otp: optValue.trim(),
      purpose: "signup",
    });
    if (response?.status) {
      localStorage.clear();
      DisplayNotification("success", "Success", response?.data?.message);
      setLoading(false);
      navigate("/sign-in");
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const onChange = (text) => {
    setOtpValue(text);
  };

  const sharedProps = {
    onChange,
  };

  if (hasAuthToken()) {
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

                <div className="row g-9 mb-5 align-items-center">
                  <div className="col-md-6 fv-row my-7">
                    {/* <label className={`fs-6 fw-bold mb-2 text-white required`}>
                      First Name
                    </label> */}
                    <Input
                      disabled={Object.entries(verifyUserData)?.length > 0}
                      className="ant_common_input auth-input"
                      placeholder="Name"
                      size="large"
                      value={userInfo?.name}
                      onChange={(e) => {
                        setUserInfo({
                          ...userInfo,
                          name: e.target.value,
                        });
                      }}
                    />
                  </div>
                  <div className="col-md-6 fv-row my-7">
                    {/* <label className={`fs-6 fw-bold mb-2 text-white required`}>
                      Contact No
                    </label> */}
                    <Input
                      disabled={Object.entries(verifyUserData)?.length > 0}
                      className="ant_common_input auth-input"
                      placeholder="Contact No"
                      size="large"
                      value={userInfo?.contact_no}
                      onChange={(e) => {
                        setUserInfo({
                          ...userInfo,
                          contact_no: e.target.value,
                        });
                      }}
                    />
                  </div>
                </div>
                <div className="row g-9 mb-5 align-items-center">
                  <div className="col-md-12 fv-row my-7">
                    {/* <label className={`fs-6 fw-bold mb-2 text-white required`}>
                      Email
                    </label> */}
                    <Input
                      type="text"
                      disabled={Object.entries(verifyUserData)?.length > 0}
                      className="ant_common_input auth-input"
                      placeholder="Email"
                      size="large"
                      value={userInfo?.email}
                      onChange={(e) => {
                        setUserInfo({
                          ...userInfo,
                          email: e.target.value,
                        });
                      }}
                    />
                  </div>
                  {Object.entries(verifyUserData)?.length === 0 && (
                    <div className="col-md-12 fv-row mt-3 mb-7">
                      {/* <label className={`fs-6 fw-bold mb-2 text-white required`}>
                      Password
                    </label> */}
                      <Input.Password
                        className="ant_common_input auth-input"
                        disabled={isShowOTP}
                        placeholder="Password"
                        size="large"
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
                        <Input.OTP variant="filled" {...sharedProps} />
                      </div>
                      <div className="d-grid mt-10">
                        <button
                          type="submit"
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
                            <span className="indicator-label">Verify Code</span>
                          )}
                        </button>
                      </div>
                    </>
                  )}

                  {Object.entries(verifyUserData)?.length === 0 && (
                    <>
                      <div className="d-grid mt-10">
                        <button
                          type="submit"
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
                <Link to="/sign-in" className="auth-link">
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
