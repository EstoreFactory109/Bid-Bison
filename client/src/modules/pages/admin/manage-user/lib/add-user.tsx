import {
  Input,
  Radio,
  Select,
  Skeleton,
  Transfer,
  Upload,
  message,
} from "antd";
import { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../../config";
import { AddUserWrapper } from "../style";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const EMAIL_TAKEN_MSG =
  "This email is already used by another account. One email can only be used for one account.";

export default function ({ show, onHide, data }) {
  const [sending, setSending] = useState(false);
  // Inline email state: a format error, or "taken" from the live check / the server.
  const [emailError, setEmailError] = useState<string | null>(null);
  const [emailChecking, setEmailChecking] = useState(false);
  const [userId, setUserId] = useState("");
  const [password, set_password] = useState("");
  const [confirm_pass, set_confirm_pass] = useState("");
  const [fileList, setFileList] = useState([]);
  const [loading, setLoading] = useState(true);
  const [countriesLoading, setCountriesLoading] = useState(true);
  const [currentUserList, setCurrentUserList] = useState([]);
  const [selectedAgencyList, setSelectedAgencyList] = useState([]);
  const [allCountry, setAllCountry] = useState([]);

  const [userData, setUserData] = useState({
    name: "",
    email: "",
    contact_no: "",
    country_code: null,
    // address: "",
    user_type: 3,
    stripe_status: "active",
    email_subscribed: 1,
  });
  useEffect(() => {
    if (data?.id) {
      setUserId(data?.id);
      setSelectedAgencyList(Array.isArray(data?.seller_ids) ? data?.seller_ids : []);
      setUserData({
        ...userData,
        name: data?.name,
        email: data?.email,
        contact_no: data?.contact_no,
        country_code: data?.country_code,
        // address: data?.address,
        user_type: data?.user_type,
        stripe_status: data?.stripe_status === "inactive" ? "inactive" : "active",
        email_subscribed: data?.email_subscribed === 0 ? 0 : 1,
      });
    }
    GetAllUserList();
    GetAllCountry();
  }, [data]);

  // Validate the email as it is typed or pasted. Format first (instant), then — only for
  // an address that differs from the account's current one — ask the server whether
  // another account already uses it. Debounced, and a stale answer for an address that
  // has since been edited is dropped.
  useEffect(() => {
    const email = String(userData?.email ?? "").trim();
    setEmailChecking(false);
    if (!email) { setEmailError(null); return; }
    if (!EMAIL_RE.test(email)) {
      setEmailError("Please enter a valid email address (e.g. name@company.com).");
      return;
    }
    setEmailError(null);
    if (userId && email.toLowerCase() === String(data?.email ?? "").toLowerCase()) return;

    let stale = false;
    setEmailChecking(true);
    const timer = setTimeout(async () => {
      const response = await MakeApiCall("user/check-email", "post", { email }, true);
      if (stale) return;
      setEmailChecking(false);
      if (response?.status && (response.data as any)?.is_email === false) {
        setEmailError(EMAIL_TAKEN_MSG);
      }
      // A failed check is not treated as "taken": the server re-checks on submit.
    }, 450);
    return () => { stale = true; clearTimeout(timer); };
  }, [userData?.email, userId, data?.email]);

  const GetAllUserList = async () => {
    const response = await MakeApiCall(
      `user/get-all-seller`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      setLoading(false);
      setCurrentUserList(Array.isArray(response?.data) ? response.data : []);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetAllCountry = async () => {
    const response = await MakeApiCall(`countries`, `get`, null, true);
    setCountriesLoading(false);
    if (response?.status) {
      const list = (response.data as any)?.countries;
      setAllCountry(Array.isArray(list) ? list : []);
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
    message.destroy();
    const email = String(userData.email ?? "").trim();
    if (!EMAIL_RE.test(email)) {
      setEmailError("Please enter a valid email address (e.g. name@company.com).");
      setSending(false);
      return;
    }
    if (emailError) {
      setSending(false);
      return;
    }
    message.loading("Loading", 0);

    const newSeller = selectedAgencyList?.join(",") ?? "";
    const mergedContactNo = buildMergedContactNo(userData.contact_no, userData.country_code);

    let response;
    if (userId) {
      response = await MakeApiCall(
        `user/${userId}`,
        "post",
        {
          name: userData.name,
          email,
          contact_no: mergedContactNo,
          country_code: userData.country_code,
          user_type: String(userData.user_type),
          seller_id: newSeller,
          stripe_status: userData.stripe_status,
          email_subscribed: userData.email_subscribed,
        },
        true,
        false
      );
    } else {
      const formData = new FormData();
      formData.append("contact_no", mergedContactNo);
      if (userData.country_code) formData.append("country_code", userData.country_code);
      formData.append("name", userData.name ?? "");
      formData.append("user_type", String(userData.user_type));
      formData.append("seller_id", newSeller);
      if (fileList?.[0]?.originFileObj) {
        formData.append("photo", fileList[0].originFileObj);
      }
      formData.append("email", email);
      formData.append("password", password);
      response = await MakeApiCall("user", "post", formData, true, true);
    }

    if (response?.status) {
      setSending(false);
      message.destroy();
      DisplayNotification("success", "Success", response?.message ?? "User updated successfully.");
      onHide();
    } else {
      message.destroy();
      setSending(false);
      // Duplicate email (409): show it on the field, where the admin is looking.
      if (/already (exists|used|in use)/i.test(response?.message ?? "")) {
        setEmailError(EMAIL_TAKEN_MSG);
        DisplayNotification("error", "Email already exists", EMAIL_TAKEN_MSG);
      } else {
        DisplayNotification("error", "Error", response?.message);
      }
    }
  };

  const setUserDataValue = (key, value) => {
    const common_data = {
      ...userData,
      [key]: value,
    };
    setUserData(common_data);
  };

  const handleChange = ({ fileList: newFileList }) => setFileList(newFileList);
  return (
    <>
      <Modal show={show} onHide={onHide} size="lg" centered backdrop="static">
        <Modal.Header closeButton>
          <Modal.Title>{userId ? "Update " : "Add "} User</Modal.Title>
        </Modal.Header>
        <Modal.Body>
          <AddUserWrapper>
            <div style={{ minHeight: "300px" }}>
              <div>
                {!data?.id && (
                  <div className="row mb-6 mt-4 align-items-center">
                    {/*begin::Label*/}
                    <label className="col-lg-4 fs-6 fw-bold mb-2">Avatar</label>
                    {/*end::Label*/}
                    {/*begin::Col*/}
                    <div className="col-lg-8">
                      {/*begin::Image input*/}
                      <div className="image-input image-input-outline">
                        <Upload
                          listType="picture-card"
                          fileList={fileList}
                          maxCount={1}
                          accept=".png, .jpg, .jpeg"
                          onChange={(e) => {
                            handleChange(e);
                          }}
                        >
                          {fileList.length == 1 ? null : (
                            <>
                              <div style={{ position: "relative" }}>
                                <button
                                  className="btn btn-icon btn-bg-light btn-active-color-primary btn-sm me-2"
                                  style={{
                                    position: "absolute",
                                    top: "-35px",
                                    right: "-38px",
                                  }}
                                >
                                  <i className="ki-outline ki-pencil fs-2 text-primary" />
                                </button>
                                <div
                                  style={{
                                    height: "60px",
                                    width: "60px",
                                    background: "#E5484D",
                                    borderRadius: "30px",
                                    color: "rgb(255, 255, 255)",
                                    boxShadow:
                                      "#a39797 0px -50px 36px -28px inset",
                                  }}
                                  className="d-flex justify-content-center align-items-center"
                                >
                                  <img
                                    src="/assets/media/user.png"
                                    style={{ width: "45px" }}
                                  />
                                </div>
                              </div>
                            </>
                          )}
                        </Upload>
                      </div>
                      {/*end::Image input*/}
                      {/*begin::Hint*/}
                      <div className="form-text">
                        Allowed file types: png, jpg, jpeg.
                      </div>
                      {/*end::Hint*/}
                    </div>
                    {/*end::Col*/}
                  </div>
                )}

                <div className="row g-9 mb-5 align-items-center ">
                  <div className="col-md-6 fv-row">
                    <label className="fs-6 fw-bold mb-2 required ">Name</label>
                    <Input
                      type="text"
                      className="ant_common_input form-control"
                      // variant="filled"
                      size="large"
                      value={userData?.name}
                      onChange={(e) => {
                        setUserDataValue("name", e.target.value);
                      }}
                    />
                  </div>
                  <div className="col-md-6 fv-row">
                    <label className="fs-6 fw-bold mb-2 required">Email</label>
                    <Input
                      type="text"
                      className="ant_common_input form-control d-flex"
                      size="large"
                      status={emailError ? "error" : undefined}
                      value={userData?.email}
                      onChange={(e) => {
                        setUserDataValue("email", e.target.value);
                      }}
                    />
                    {emailError && (
                      <div className="form-text text-danger">{emailError}</div>
                    )}
                    {!emailError && emailChecking && (
                      <div className="form-text text-muted">Checking availability…</div>
                    )}
                    {!emailError && !emailChecking && !!userId &&
                      String(userData?.email ?? "").trim().toLowerCase() !==
                        String(data?.email ?? "").toLowerCase() && (
                        <div className="form-text text-warning">
                          The user will sign in with this new address from now on.
                        </div>
                      )}
                  </div>
                </div>
                <div className="row g-9 mb-5 align-items-center">
                  <div className="col-md-8 fv-row">
                    <label className="fs-6 fw-bold mb-2 required">
                      Contact Number
                    </label>
                    <div className="d-flex gap-2" style={{ width: "100%" }}>
                      <Select
                        showSearch
                        size="large"
                        loading={countriesLoading}
                        placeholder="+Code"
                        className="ant_common_input"
                        style={{ width: "145px", flexShrink: 0 }}
                        value={userData?.country_code}
                        getPopupContainer={(triggerNode) =>
                          triggerNode.parentNode
                        }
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
                        onChange={(e) => {
                          setUserDataValue("country_code", e);
                        }}
                      />
                      <Input
                        type="text"
                        className="ant_common_input form-control"
                        size="large"
                        style={{ flex: 1 }}
                        placeholder="Phone number"
                        value={userData?.contact_no}
                        onChange={(e) => {
                          setUserDataValue("contact_no", e.target.value);
                        }}
                      />
                    </div>
                  </div>

                  {/* <div className="col-md-6 fv-row">
                    <label className="fs-6 fw-bold mb-2 required">
                      Address
                    </label>
                    <Input
                      type="text"
                      className="ant_common_input form-control d-flex"
                      size="large"
                      autoComplete="new-address"
                      value={userData?.address}
                      onChange={(e) => {
                        setUserDataValue("address", e.target.value);
                      }}
                    />
                  </div> */}
                </div>
                {!userId && (
                  <div className="row g-9 mb-5 align-items-center">
                    <div className="col-md-6 fv-row">
                      <label className="fs-6 fw-bold mb-2 required">
                        Passowrd
                      </label>
                      <Input.Password
                        className="ant_common_input form-control d-flex"
                        size="large"
                        autoComplete="new-password"
                        value={password}
                        onChange={(e) => {
                          set_password(e.target.value);
                        }}
                      />
                    </div>
                    <div className="col-md-6 fv-row">
                      <label className="fs-6 fw-bold mb-2 required">
                        Confirm Passowrd
                      </label>
                      <Input.Password
                        className="ant_common_input form-control d-flex"
                        size="large"
                        value={confirm_pass}
                        onChange={(e) => {
                          set_confirm_pass(e.target.value);
                        }}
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

                <div className="row mt-4">
                  <div className="col-md-12 fv-row">
                    <label className="fs-6 fw-bold mb-2 required me-4">
                      User Type
                    </label>
                    <Radio.Group
                      disabled={data?.id}
                      onChange={(e) => {
                        setUserDataValue("user_type", e.target.value);
                      }}
                      value={userData?.user_type}
                    >
                      <Radio value={3}>Seller</Radio>
                      <Radio value={2}>User</Radio>
                    </Radio.Group>
                  </div>
                </div>
                {!!userId && (
                  <div className="row mt-4">
                    <div className="col-md-12 fv-row">
                      <label className="fs-6 fw-bold mb-2 required me-4">
                        Account Status
                      </label>
                      <Radio.Group
                        onChange={(e) => {
                          setUserDataValue("stripe_status", e.target.value);
                        }}
                        value={userData?.stripe_status}
                      >
                        <Radio value="active">Active</Radio>
                        <Radio value="inactive">Inactive</Radio>
                      </Radio.Group>
                    </div>
                  </div>
                )}
                {!!userId && (
                  <div className="row mt-4">
                    <div className="col-md-12 fv-row">
                      <label className="fs-6 fw-bold mb-2 me-4">
                        Email Notifications
                      </label>
                      <Radio.Group
                        onChange={(e) => {
                          setUserDataValue("email_subscribed", e.target.value);
                        }}
                        value={userData?.email_subscribed}
                      >
                        <Radio value={1}>Yes</Radio>
                        <Radio value={0}>No</Radio>
                      </Radio.Group>
                    </div>
                  </div>
                )}
                {loading ? (
                  <div className="row mt-5 px-0 mx-0">
                    <div
                      className="col-5 p-4"
                      style={{
                        border: "1px solid #d3d3d3",
                        borderRadius: "8px",
                      }}
                    >
                      <Skeleton active />
                    </div>
                    <div className="col-2"></div>
                    <div
                      className="col-5 p-4"
                      style={{
                        border: "1px solid #d3d3d3",
                        borderRadius: "8px",
                      }}
                    >
                      <Skeleton active />
                    </div>
                  </div>
                ) : (
                  userData?.user_type === 2 && (
                    <Transfer
                      className="mt-5"
                      dataSource={currentUserList?.map((d) => ({
                        key: d?.id,
                        title: d?.name ?? "",
                        name: d?.name,
                        email: d?.email,
                      }))}
                      showSearch
                      filterOption={(input, option) =>
                        (option?.name ?? "")
                          .toLowerCase()
                          .includes(input.toLowerCase())
                      }
                      listStyle={{
                        width: 500,
                        height: 300,
                      }}
                      titles={[`All Sellers`, "Assign Seller"]}
                      targetKeys={selectedAgencyList}
                      onChange={setSelectedAgencyList}
                      oneWay={true}
                      showSelectAll={false}
                      render={(item: any) => (
                        <>
                          <div className="fw-bold">{item.name}</div>
                          <span>{item.email}</span>
                        </>
                      )}
                      locale={{
                        itemUnit: "Seller", // Changes "item" to "user" in singular form
                        itemsUnit: "Sellers", // Changes "items" to "users" in plural form
                        notFoundContent: "No users found", // Custom message when no items are available
                        searchPlaceholder: "Search users", // Custom placeholder text
                      }}
                    />
                  )
                )}

                {/* {userData?.user_type === 2 && (
                  <>
                    <div className="col-12">
                      <label className="fs-6 text-muted">
                        Assign Existing Seller to User
                      </label>
                    </div>
                    <div className="col-12 mt-2">
                      <div className="row">
                        <div className="col-12 d-flex align-items-center justify-content-between">
                          <div
                            className="p-5"
                            style={{
                              width: "45%",
                              border: "1px dashed #b1b1b1c4",
                              borderRadius: "5px",
                            }}
                          >
                            <label className="fw-bold fs-6 mb-4">
                              Current User List
                            </label>
                            <div style={{ height: "200px", overflow: "auto" }}>
                              {currentUserList?.map((d) => {
                                return (
                                  <div>
                                    <div>
                                      <Checkbox
                                        checked={d?.checked}
                                        onChange={(e) => {
                                          setCurrentUserList((prev) => {
                                            return prev?.map((p) => {
                                              if (p?.id === d?.id) {
                                                if (e.target.checked) {
                                                  return {
                                                    ...p,
                                                    checked: true,
                                                  };
                                                } else {
                                                  return {
                                                    ...p,
                                                    checked: false,
                                                  };
                                                }
                                              } else {
                                                return p;
                                              }
                                            });
                                          });
                                          setTempUserList((prev) => {
                                            if (e?.target?.checked) {
                                              return [...prev, d];
                                            } else {
                                              return prev.filter(
                                                (uId) => uId?.id !== d?.id
                                              );
                                            }
                                          });
                                        }}
                                      />
                                      <label className="ms-3">{d?.name}</label>
                                    </div>
                                    <div className="separator separator-dashed mt-1 mb-3" />
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                          <div>
                            <div>
                              <i
                                className="ki-outline ki-arrow-right fs-1 cursor-pointer"
                                onClick={() => {
                                  setSelectedAgencyList([
                                    ...selectedAgencyList,
                                    ...tempUserList,
                                  ]);
                                  const difference = currentUserList.filter(
                                    (d) =>
                                      !tempUserList.some((c) => d.id === c.id)
                                  );
                                  setCurrentUserList(difference);
                                  setTempUserList([]);
                                }}
                              />
                            </div>
                          </div>
                          <div
                            className="p-5"
                            style={{
                              width: "45%",
                              border: "1px dashed #b1b1b1c4",
                              borderRadius: "5px",
                            }}
                          >
                            <label className="fw-bold fs-6 mb-4">
                              Assign to Agency
                            </label>
                            <div style={{ height: "200px", overflow: "auto" }}>
                              {selectedAgencyList?.map((d) => {
                                return (
                                  <div>
                                    <div>
                                      <label className="ms-3">{d?.name}</label>
                                    </div>
                                    <div className="separator separator-dashed mt-1 mb-3" />
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </div>
                      </div>
                    </div>
                  </>
                )} */}
              </div>
            </div>
          </AddUserWrapper>
        </Modal.Body>
        <Modal.Footer>
          <button
            type="button"
            className="btn btn-light fs-7"
            onClick={onHide}
          >
            Close
          </button>
          <button
            type="button"
            className="btn btn-primary fs-7"
            onClick={() => {
              if (password !== confirm_pass) {
                message.destroy();
                message.warning("Password and Confirm password not matched");
              } else {
                setSending(true);
                // console.log({
                //   ...userData,
                //   selected: userData?.platforms?.[0],
                // });
                onSubmitUser();
              }
            }}
            disabled={
              sending ||
              !userData?.name ||
              !userData?.email ||
              !!emailError ||
              emailChecking ||
              (!userId && (!userData?.contact_no || !userData?.country_code))
              // !userData?.address
            }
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
