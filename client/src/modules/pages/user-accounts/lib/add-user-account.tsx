import { Input, Select, message } from "antd";
import React, { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";
import { AddUserWrapper } from "../../admin/manage-user/style";

const EMAIL_RE = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;

export default function ({ show, onHide, data, onSuccess }) {
  const [sending, setSending] = useState(false);
  const [userId, setUserId] = useState("");
  const [password, set_password] = useState("");
  const [confirm_pass, set_confirm_pass] = useState("");
  const [allCountry, setAllCountry] = useState<any[]>([]);
  const [countriesLoading, setCountriesLoading] = useState(true);
  const [userData, setUserData] = useState<any>({
    name: "",
    email: "",
    contact_no: "",
    country_code: null,
  });

  useEffect(() => {
    if (data?.id) {
      setUserId(data?.id);
      setUserData({
        name: data?.name ?? "",
        email: data?.email ?? "",
        contact_no: data?.contact_no ?? "",
        country_code: data?.country_code ?? null,
      });
    }
    GetAllCountry();
  }, [data]);

  const GetAllCountry = async () => {
    const cached = localStorage.getItem("countries_cache");
    if (cached) {
      try {
        const list = JSON.parse(cached);
        if (Array.isArray(list) && list.length > 0) {
          setAllCountry(list);
          setCountriesLoading(false);
        }
      } catch {
        /* ignore */
      }
    }
    const response = await MakeApiCall(`countries`, `get`, null, true);
    setCountriesLoading(false);
    if (response?.status) {
      const list = (response.data as any)?.countries;
      if (Array.isArray(list) && list.length > 0) {
        setAllCountry(list);
        localStorage.setItem("countries_cache", JSON.stringify(list));
      }
    }
  };

  const buildMergedContactNo = (contactNo: any, isoCode: any): string => {
    const trimmed = String(contactNo ?? "").trim();
    if (!isoCode) return trimmed;
    const country = allCountry.find((c: any) => c?.code === isoCode);
    if (!country?.phone_code) return trimmed;
    const prefix = `+${country.phone_code}`;
    if (!trimmed) return "";
    return trimmed.startsWith(prefix) ? trimmed : `${prefix} ${trimmed}`;
  };

  const onSubmitUser = async () => {
    // Use the agency's OWN (main) token for client-management calls.
    localStorage.setItem("token_type", "main_token");
    message.destroy();
    message.loading("Loading", 0);

    const mergedContactNo = buildMergedContactNo(userData?.contact_no, userData?.country_code);

    const response = userId
      ? await MakeApiCall(
          `user/agency/client/${userId}`,
          "post",
          {
            name: userData?.name,
            contact_no: mergedContactNo,
            country_code: userData?.country_code,
          },
          true,
          false
        )
      : await MakeApiCall(
          "user/agency/client",
          "post",
          {
            name: userData?.name,
            email: userData?.email,
            password: password,
            contact_no: mergedContactNo,
            country_code: userData?.country_code,
            seller_name: userData?.name,
          },
          true,
          false
        );

    localStorage.setItem("token_type", "");
    if (response?.status) {
      setSending(false);
      message.destroy();
      DisplayNotification("success", "Success", response?.message);
      onSuccess();
      onHide();
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
      setSending(false);
    }
  };

  const setUserDataValue = (key: string, value: any) =>
    setUserData((prev: any) => ({ ...prev, [key]: value }));

  const emailValid = userId || (userData?.email && EMAIL_RE.test(userData.email));
  const isSubmitDisabled =
    sending ||
    !userData?.name?.trim() ||
    !userData?.country_code ||
    !String(userData?.contact_no ?? "").trim() ||
    (!userId &&
      (!userData?.email?.trim() || !emailValid || !password || !confirm_pass));

  return (
    <>
      <Modal show={show} onHide={onHide} size="md" centered backdrop="static">
        <Modal.Header closeButton>
          <Modal.Title>{userId ? "Update " : "Add "} Client</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <AddUserWrapper>
            <div style={{ minHeight: "300px" }}>
              <div className="row g-9 mb-5 align-items-center mt-1">
                <div className="col-md-12 fv-row">
                  <label className="fs-6 fw-bold mb-2 required">Full Name</label>
                  <Input
                    type="text"
                    className="ant_common_input form-control"
                    size="large"
                    value={userData?.name}
                    onChange={(e) => setUserDataValue("name", e.target.value)}
                  />
                </div>
              </div>

              <div className="row g-9 mb-5 align-items-center">
                <div className="col-md-12 fv-row">
                  <label className="fs-6 fw-bold mb-2 required">Phone Number</label>
                  <div className="d-flex gap-2" style={{ width: "100%" }}>
                    <Select
                      showSearch
                      size="large"
                      loading={countriesLoading}
                      placeholder="+Code"
                      className="ant_common_input"
                      style={{ width: "145px", flexShrink: 0 }}
                      value={userData?.country_code}
                      getPopupContainer={(triggerNode) => triggerNode.parentNode}
                      filterOption={(input, option: any) =>
                        `${option?.phone_code ?? ""} ${option?.name ?? ""} ${option?.value ?? ""}`
                          .toLowerCase()
                          .includes(input.toLowerCase())
                      }
                      options={allCountry?.map((d: any) => ({
                        value: d?.code,
                        phone_code: d?.phone_code,
                        name: d?.name,
                        label: `+${d?.phone_code} ${d?.name}`,
                      }))}
                      labelRender={(props: any) => {
                        const c = allCountry?.find((d: any) => d?.code === props.value);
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
                      onChange={(e) => setUserDataValue("country_code", e)}
                    />
                    <Input
                      type="text"
                      className="ant_common_input form-control"
                      size="large"
                      style={{ flex: 1 }}
                      placeholder="Phone number"
                      value={userData?.contact_no}
                      onChange={(e) => setUserDataValue("contact_no", e.target.value)}
                    />
                  </div>
                </div>
              </div>

              <div className="row g-9 mb-5 align-items-center">
                <div className="col-md-12 fv-row">
                  <label className="fs-6 fw-bold mb-2 required">Email</label>
                  <Input
                    type="text"
                    className="ant_common_input form-control d-flex"
                    size="large"
                    disabled={!!userId}
                    value={userData?.email}
                    onChange={(e) => !userId && setUserDataValue("email", e.target.value)}
                  />
                </div>
              </div>

              {!userId && (
                <div className="row g-9 mb-5 align-items-center">
                  <div className="col-md-6 fv-row">
                    <label className="fs-6 fw-bold mb-2 required">Password</label>
                    <Input.Password
                      className="ant_common_input form-control d-flex"
                      size="large"
                      autoComplete="new-password"
                      value={password}
                      onChange={(e) => set_password(e.target.value)}
                    />
                  </div>
                  <div className="col-md-6 fv-row">
                    <label className="fs-6 fw-bold mb-2 required">Confirm Password</label>
                    <Input.Password
                      className="ant_common_input form-control d-flex"
                      size="large"
                      value={confirm_pass}
                      onChange={(e) => set_confirm_pass(e.target.value)}
                      onBlur={(e) => {
                        if (password !== e.target.value) {
                          set_confirm_pass("");
                          message.destroy();
                          DisplayNotification(
                            "info",
                            "Info",
                            "Password and Confirm password not matched"
                          );
                        }
                      }}
                    />
                  </div>
                </div>
              )}

              <div className="row">
                <div className="col-12">
                  <p className="text-muted fs-7 mb-0 mt-2">
                    <span className="text-danger fw-bold">*</span> All fields are required
                  </p>
                </div>
              </div>
            </div>
          </AddUserWrapper>
        </Modal.Body>
        <Modal.Footer>
          <button type="button" className="btn btn-light-danger fs-7" onClick={onHide}>
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary fs-7"
            onClick={() => {
              if (!userId && password !== confirm_pass) {
                message.destroy();
                message.warning("Password and Confirm password not matched");
              } else if (!userId && !EMAIL_RE.test(userData?.email ?? "")) {
                message.destroy();
                message.warning("Enter a valid email address");
              } else {
                setSending(true);
                onSubmitUser();
              }
            }}
            disabled={isSubmitDisabled}
          >
            Submit
            {sending && (
              <span className="spinner-border spinner-border-sm align-middle ms-2" />
            )}
          </button>
        </Modal.Footer>
      </Modal>
    </>
  );
}
