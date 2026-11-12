import { useState } from "react";
import { Input, Modal } from "antd";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../../config";

const EMAIL_RE = /^[a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,}$/;

interface Props {
  open: boolean;
  onClose: () => void;
  onInvited: () => void;
}

/** Invite a new account manager: the email gets a link to set their password. */
const InviteModal = ({ open, onClose, onInvited }: Props) => {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [saving, setSaving] = useState(false);

  const emailInvalid = email.length > 0 && !EMAIL_RE.test(email.trim());
  const canSend = name.trim().length > 0 && EMAIL_RE.test(email.trim()) && !saving;

  const send = async () => {
    if (!canSend) return;
    setSaving(true);
    const res: any = await MakeApiCall(
      "admin/account-managers/invite",
      "post",
      { name: name.trim(), email: email.trim() },
      true
    );
    setSaving(false);
    if (res?.status) {
      DisplayNotification("success", "Invitation sent", `We emailed an invitation to ${email.trim()}.`);
      setName("");
      setEmail("");
      onInvited();
      onClose();
    } else {
      DisplayNotification("error", "Error", res?.message || "Could not send the invitation.");
    }
  };

  return (
    <Modal
      title="Invite an account manager"
      open={open}
      onCancel={onClose}
      onOk={send}
      okText="Send invitation"
      okButtonProps={{ disabled: !canSend, loading: saving }}
      destroyOnClose
    >
      <p className="text-muted mb-5">
        They get an email with a link to set their password. After that they can sign in and see only
        the accounts you assign to them.
      </p>
      <div className="mb-4">
        <label className="fw-bold mb-2">Name</label>
        <Input size="large" value={name} onChange={(e) => setName(e.target.value)} placeholder="Full name" />
      </div>
      <div>
        <label className="fw-bold mb-2">Email</label>
        <Input
          size="large"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          onPressEnter={send}
          placeholder="name@company.com"
          status={emailInvalid ? "error" : undefined}
        />
        {emailInvalid && <div className="text-danger fs-7 mt-1">Enter a valid email address</div>}
      </div>
    </Modal>
  );
};

export default InviteModal;
