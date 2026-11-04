import { Modal } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../apis/make-api-call";

/**
 * A one-off message the team left for this account (backend account_notices), shown once the
 * next time the seller opens Bid Bison. Closing it, or following its button, marks it seen;
 * an admin looking in through "Login as user" sees it without using it up (the server decides).
 */
export interface AccountNotice {
  id: number;
  title: string;
  body: string;
  cta_label: string | null;
  cta_path: string | null;
}

/** The body as paragraphs (blank lines split them). */
export function noticeParagraphs(body: string): string[] {
  return String(body ?? "").split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
}

export default function AccountNoticeModal() {
  const [notice, setNotice] = useState<AccountNotice | null>(null);
  const navigate = useNavigate();

  useEffect(() => {
    let live = true;
    MakeApiCall("notices/pending", "get", null, true).then((res) => {
      const n = (res?.data as any)?.data as AccountNotice | null;
      if (live && n?.id) setNotice(n);
    });
    return () => { live = false; };
  }, []);

  if (!notice) return null;
  const close = (then?: () => void) => {
    MakeApiCall(`notices/${notice.id}/seen`, "post", {}, true);
    setNotice(null);
    then?.();
  };

  return (
    <Modal
      open
      title={notice.title}
      onCancel={() => close()}
      maskClosable={false}
      okText={notice.cta_label || "OK"}
      cancelText="Close"
      cancelButtonProps={{ style: { display: notice.cta_path ? undefined : "none" } }}
      onOk={() => close(notice.cta_path ? () => navigate(notice.cta_path!) : undefined)}
    >
      {noticeParagraphs(notice.body).map((p, i) => (
        <p key={i} className="fs-6 text-gray-800">{p}</p>
      ))}
    </Modal>
  );
}
