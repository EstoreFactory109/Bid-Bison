import { useEffect, useState } from "react";
import { Link, Navigate, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { DisplayNotification, safeJsonParse } from "../../../config";
import { Alert, Input, Select } from "antd";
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
  const [allCountry, setAllCountry] = useState<any[]>([]);
  const [countriesLoading, setCountriesLoading] = useState(true);
  const [countryCode, setCountryCode] = useState<string | null>(null);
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
    MakeApiCall("countries", "get", null, false).then((res: any) => {
      setCountriesLoading(false);
      if (res?.status) {
        const list = (res.data as any)?.countries;
        if (Array.isArray(list)) setAllCountry(list);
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
      ...userInfo,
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

                <div className="row g-5 mb-5 align-items-center">
                  <div className="col-md-12 fv-row">
                    <Input
                      disabled={Object.entries(verifyUserData)?.length > 0}
                      className="ant_common_input auth-input"
                      placeholder="Full Name"
                      size="large"
                      style={{ height: '50px' }}
                      value={userInfo?.name}
                      onChange={(e) => {
                        setUserInfo({
                          ...userInfo,
                          name: e.target.value,
                        });
                      }}
                    />
                  </div>
                  <div className="col-md-12 fv-row">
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
                            <span style={{ display: "flex", alignItems: "center", gap: "5px" }}>
                              <img
                                src={`https://flagcdn.com/w20/${(c.code as string).toLowerCase()}.png`}
                                style={{ width: "16px", height: "12px", objectFit: "cover" }}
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
                    <Input
                      type="text"
                      disabled={Object.entries(verifyUserData)?.length > 0}
                      className="ant_common_input auth-input"
                      placeholder="Email"
                      size="large"
                      style={{ height: '50px' }}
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
                    <div className="col-md-12 fv-row">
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
