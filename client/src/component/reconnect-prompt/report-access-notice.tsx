import { Modal } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../apis/make-api-call";

/**
 * Tells a seller that Amazon refuses one of their Seller Central reports (onboarding/status
 * `reportAccess`, from user_credentials.report_access_denied written by ts_pipeline).
 *
 * Today that is Sales and Traffic, which needs Amazon's "Brand Analytics" role on our app.
 * Two cases, decided by the backend (utils/sp-report-access.util.ts):
 *   - `ours`: the app does not have the role yet. A reconnect would change nothing, so the
 *     seller is only told what is affected, once per refusal.
 *   - `reconnect`: the app has the role; the seller's authorization predates it and one
 *     reconnect fixes it. Asked again each visit, like the broken-connection prompt.
 * Stays quiet while the connection itself needs reconnecting (ReconnectPromptModal covers it).
 */

interface ReportAccessIssue {
  marketplace: string;
  marketplace_id: string;
  report_type: string;
  report: string;
  role: string | null;
  since: number;
  action: "reconnect" | "ours";
}

const SEEN_KEY = "report_access_notice_seen";
const SESSION_KEY = "report_access_reconnect_dismissed";

const keyOf = (i: ReportAccessIssue) => `${i.report_type}|${i.marketplace_id}|${i.since}`;

function readSeen(): string[] {
  try { return JSON.parse(localStorage.getItem(SEEN_KEY) || "[]"); } catch { return []; }
}

const ReportAccessNotice = () => {
  const navigate = useNavigate();
  const [items, setItems] = useState<ReportAccessIssue[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const res = (await MakeApiCall("onboarding/status", "get", null, true)) as any;
      const data = res?.data?.data ?? {};
      if ((data.needsReconnect ?? []).length) return;
      const all: ReportAccessIssue[] = data.reportAccess ?? [];
      let dismissedThisVisit = false;
      try { dismissedThisVisit = sessionStorage.getItem(SESSION_KEY) === "1"; } catch { /* show it */ }
      const seen = new Set(readSeen());
      const show = all.filter((i) => (i.action === "reconnect" ? !dismissedThisVisit : !seen.has(keyOf(i))));
      if (cancelled || !show.length) return;
      setItems(show);
      setOpen(true);
    })();
    return () => { cancelled = true; };
  }, []);

  if (!items.length) return null;
  const reconnect = items.some((i) => i.action === "reconnect");
  const reports = [...new Set(items.map((i) => i.report))];
  const markets = [...new Set(items.map((i) => i.marketplace).filter(Boolean))];
  const since = Math.min(...items.map((i) => i.since).filter(Boolean));
  const sinceText = since ? new Date(since * 1000).toLocaleDateString(undefined, { day: "numeric", month: "short" }) : null;

  const close = () => {
    try {
      if (reconnect) sessionStorage.setItem(SESSION_KEY, "1");
      localStorage.setItem(SEEN_KEY, JSON.stringify([...new Set([...readSeen(), ...items.map(keyOf)])].slice(-50)));
    } catch { /* nothing to do */ }
    setOpen(false);
  };

  const what = (
    <>
      the <strong>{reports.join(" and ")}</strong> report
      {markets.length ? <> for <strong>{markets.join(", ")}</strong></> : null}
    </>
  );

  return (
    <Modal
      open={open}
      onCancel={close}
      width={560}
      maskClosable={false}
      title={reconnect ? "Reconnect Amazon Seller Central" : "One Amazon report is not arriving"}
      footer={
        reconnect
          ? [
              <button key="later" className="btn btn-light me-2" onClick={close}>Not now</button>,
              <button key="go" className="btn btn-primary" onClick={() => { close(); navigate("/setting?tab=accounts&reconnect=1"); }}>
                Reconnect now
              </button>,
            ]
          : [<button key="ok" className="btn btn-primary" onClick={close}>Got it</button>]
      }
    >
      {reconnect ? (
        <p className="fs-7 mb-4">
          Amazon needs you to reconnect Seller Central once more before it sends {what}.
          Reconnecting takes a minute and signs you in through Amazon.
        </p>
      ) : (
        <p className="fs-7 mb-4">
          {sinceText ? <>Since {sinceText}, </> : null}Amazon has not been sending {what}: it
          needs a permission our app is still getting from Amazon. Nothing is wrong with your
          account and there is nothing for you to do yet. When it is ready we will ask you to
          reconnect once.
        </p>
      )}
      <div className="alert alert-warning py-3 px-4 fs-8 mb-0">
        {items.every((i) => i.report_type === "GET_SALES_AND_TRAFFIC_REPORT")
          ? "Until then, stock rules work out days of stock from your orders report instead, and sales figures that come from this report may be a few days behind."
          : "Until then, figures that come from this report may be missing or a few days behind."}{" "}
        Everything else keeps syncing as normal.
      </div>
    </Modal>
  );
};

export default ReportAccessNotice;
