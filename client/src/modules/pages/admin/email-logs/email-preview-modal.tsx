import { useEffect, useRef, useState } from "react";
import { Modal, Skeleton } from "antd";
import dayjs from "dayjs";
import { MakeApiCall } from "../../../../apis/make-api-call";

/** A logged team email (e.g. the AI health alert) has a label, not an address, as its recipient. */
export const isTeamRecipient = (recipient: unknown): boolean =>
  typeof recipient === "string" && recipient !== "" && !recipient.includes("@");

/**
 * Email Logs → View: the email exactly as the user received it. The stored HTML is rendered
 * in an iframe with scripts blocked (sandbox without allow-scripts), above the envelope
 * lines a mail client shows. Links are switched off in the preview: most of them go through
 * click tracking, and an admin opening one would be recorded as the user's click.
 */

interface EmailLogDetail {
  id: number;
  user_name: string | null;
  recipient: string;
  email_name: string;
  subject: string | null;
  status: "sent" | "failed";
  detail: string | null;
  sent_at: number;
  from_address: string | null;
  body_html: string | null;
  attachment_names: string | null;
}

// Links off: no pointer events, and every link targets a new window, which the sandbox (no
// allow-popups) refuses, so Tab + Enter cannot follow one either.
const NO_LINKS = '<base target="_blank"><style>a{pointer-events:none!important;cursor:default!important}</style>';

const EmailPreviewModal = ({ logId, onClose }: { logId: number | null; onClose: () => void }) => {
  const [data, setData] = useState<EmailLogDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [height, setHeight] = useState(500);
  const frame = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    if (!logId) return;
    let live = true;
    setData(null);
    setError(null);
    setHeight(500);
    (async () => {
      const res = await MakeApiCall(`admin/email-logs/${logId}`, "get", null, true);
      if (!live) return;
      if (res?.status) setData(((res.data as any)?.data ?? null) as EmailLogDetail | null);
      else setError(res?.message || "Could not load this email.");
    })();
    return () => { live = false; };
  }, [logId]);

  // The frame takes the email's own height, up to 55% of the screen; a longer email scrolls
  // inside the frame, so the modal stays short.
  const fit = () => {
    const doc = frame.current?.contentDocument;
    if (doc?.body) setHeight(Math.min(Math.max(doc.documentElement.scrollHeight, 200), 4000));
  };

  const line = (label: string, value: React.ReactNode) => (
    <div className="d-flex gap-3 fs-7 mb-1">
      <span className="text-muted" style={{ minWidth: 80 }}>{label}</span>
      <span className="text-gray-900">{value}</span>
    </div>
  );

  return (
    <Modal open={logId !== null} onCancel={onClose} footer={null} width={780} centered title={data?.email_name ?? "Email"} destroyOnClose>
      {error ? (
        <div className="text-danger fs-7">{error}</div>
      ) : !data ? (
        <Skeleton active paragraph={{ rows: 8 }} />
      ) : (
        <>
          <div className="border-bottom pb-3 mb-3">
            {line("From", data.from_address || "-")}
            {line("To", isTeamRecipient(data.recipient)
              ? <>{data.recipient}</>
              : <>{data.user_name ? `${data.user_name} ` : ""}&lt;{data.recipient}&gt;</>)}
            {line("Subject", <strong>{data.subject || "-"}</strong>)}
            {line("Sent", dayjs.unix(data.sent_at).format("MMM D, YYYY h:mm A"))}
            {data.attachment_names && line("Attachments", data.attachment_names)}
            {data.status === "failed" && line("Status", <span className="text-danger">Not delivered: {data.detail || "sending failed"}</span>)}
          </div>
          {data.body_html ? (
            <>
              <iframe
                ref={frame}
                title="Email preview"
                sandbox="allow-same-origin"
                srcDoc={NO_LINKS + data.body_html}
                onLoad={fit}
                style={{ width: "100%", height, maxHeight: "55vh", border: "1px solid #eee", borderRadius: 6, background: "#fff" }}
              />
              <div className="text-muted fs-8 mt-2">Links are switched off in this preview, so opening it is not counted as the user's click.</div>
            </>
          ) : (
            <div className="text-muted fs-7">
              This email was sent before Bid Bison started keeping a copy of each email, so only the
              details above are available.
            </div>
          )}
        </>
      )}
    </Modal>
  );
};

export default EmailPreviewModal;
