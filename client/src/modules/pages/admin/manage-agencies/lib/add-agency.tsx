import { Input, Radio, message } from "antd";
import { useEffect, useState } from "react";
import { Modal } from "react-bootstrap";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../../config";
import { AddUserWrapper } from "../../manage-user/style";

/**
 * Admin create/edit modal for AGENCY accounts (user_type = 2).
 *
 * Unlike the general Add User modal, the Active/Inactive status is available at
 * creation time (agency billing is handled externally, so the admin sets the
 * initial state manually).
 */
export default function AddAgency({ show, onHide, data, onSuccess }: any) {
  const [sending, setSending] = useState(false);
  const [userId, setUserId] = useState("");
  const [password, set_password] = useState("");
  const [confirm_pass, set_confirm_pass] = useState("");
  const [userData, setUserData] = useState<any>({
    name: "",
    email: "",
    contact_no: "",
    stripe_status: "active",
  });

  useEffect(() => {
    if (data?.id) {
      setUserId(data?.id);
      setUserData({
        name: data?.name ?? "",
        email: data?.email ?? "",
        contact_no: data?.contact_no ?? "",
        stripe_status: data?.stripe_status === "inactive" ? "inactive" : "active",
      });
    }
  }, [data]);

  const setUserDataValue = (key: string, value: any) =>
    setUserData((prev: any) => ({ ...prev, [key]: value }));

  const onSubmit = async () => {
    message.destroy();
    message.loading("Loading", 0);

    // Agency name doubles as the company name — keep them in sync.
    const agencyName = userData.name ?? "";

    let response;
    if (userId) {
      response = await MakeApiCall(
        `user/${userId}`,
        "post",
        {
          name: agencyName,
          contact_no: userData.contact_no,
          company_name: agencyName,
          user_type: "2",
          stripe_status: userData.stripe_status,
        },
        true,
        false
      );
    } else {
      response = await MakeApiCall(
        "user",
        "post",
        {
          name: agencyName,
          email: userData.email ?? "",
          company_name: agencyName,
          contact_no: userData.contact_no ?? "",
          password: password,
          user_type: "2",
          stripe_status: userData.stripe_status,
        },
        true,
        false
      );
    }

    if (response?.status) {
      setSending(false);
      message.destroy();
      DisplayNotification(
        "success",
        "Success",
        response?.message ?? (userId ? "Agency updated." : "Agency created.")
      );
      onSuccess?.();
      onHide();
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
      setSending(false);
    }
  };

  return (
    <Modal show={show} onHide={onHide} size="lg" centered backdrop="static">
      <Modal.Header closeButton>
        <Modal.Title>{userId ? "Update " : "Add "} Agency</Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <AddUserWrapper>
          <div style={{ minHeight: "260px" }}>
            <div className="row g-9 mb-5 align-items-center mt-1">
              <div className="col-md-6 fv-row">
                <label className="fs-6 fw-bold mb-2 required">Agency Name</label>
                <Input
                  size="large"
                  className="ant_common_input form-control"
                  value={userData?.name}
                  onChange={(e) => setUserDataValue("name", e.target.value)}
                />
              </div>
              <div className="col-md-6 fv-row">
                <label className="fs-6 fw-bold mb-2 required">Email</label>
                <Input
                  size="large"
                  className="ant_common_input form-control d-flex"
                  disabled={!!userId}
                  value={userData?.email}
                  onChange={(e) => !userId && setUserDataValue("email", e.target.value)}
                />
              </div>
            </div>

            <div className="row g-9 mb-5 align-items-center">
              <div className="col-md-6 fv-row">
                <label className="fs-6 fw-bold mb-2">Contact Number</label>
                <Input
                  size="large"
                  className="ant_common_input form-control"
                  value={userData?.contact_no}
                  onChange={(e) => setUserDataValue("contact_no", e.target.value)}
                />
              </div>
            </div>

            {!userId && (
              <div className="row g-9 mb-5 align-items-center">
                <div className="col-md-6 fv-row">
                  <label className="fs-6 fw-bold mb-2 required">Password</label>
                  <Input.Password
                    size="large"
                    className="ant_common_input form-control d-flex"
                    autoComplete="new-password"
                    value={password}
                    onChange={(e) => set_password(e.target.value)}
                  />
                </div>
                <div className="col-md-6 fv-row">
                  <label className="fs-6 fw-bold mb-2 required">Confirm Password</label>
                  <Input.Password
                    size="large"
                    className="ant_common_input form-control d-flex"
                    value={confirm_pass}
                    onChange={(e) => set_confirm_pass(e.target.value)}
                  />
                </div>
              </div>
            )}

            <div className="row mt-4">
              <div className="col-md-12 fv-row">
                <label className="fs-6 fw-bold mb-2 required me-4">Account Status</label>
                <Radio.Group
                  onChange={(e) => setUserDataValue("stripe_status", e.target.value)}
                  value={userData?.stripe_status}
                >
                  <Radio value="active">Active</Radio>
                  <Radio value="inactive">Inactive</Radio>
                </Radio.Group>
                <div className="form-text mt-2">
                  Inactive agencies (and all their clients) are locked out until reactivated.
                </div>
              </div>
            </div>
          </div>
        </AddUserWrapper>
      </Modal.Body>
      <Modal.Footer>
        <button type="button" className="btn btn-light fs-7" onClick={onHide}>
          Close
        </button>
        <button
          type="button"
          className="btn btn-primary fs-7"
          onClick={() => {
            if (!userId && password !== confirm_pass) {
              message.destroy();
              message.warning("Password and Confirm password not matched");
            } else {
              setSending(true);
              onSubmit();
            }
          }}
          disabled={
            sending ||
            !userData?.name ||
            !userData?.email ||
            (!userId && !password)
          }
        >
          Submit
          {sending && (
            <span className="spinner-border spinner-border-sm align-middle ms-2" />
          )}
        </button>
      </Modal.Footer>
    </Modal>
  );
}
