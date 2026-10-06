import { Modal } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../apis/make-api-call";

/**
 * Tells a seller their Amazon connection has stopped working, and gives them the one thing
 * that fixes it.
 *
 * Amazon revokes an authorisation when it is removed in Seller Central, and sometimes
 * simply when an account has gone untouched long enough. Nothing in the product said so:
 * every sync, rule and report stopped, and the first sign was Amazon's own 400-character
 * error on whatever page the seller happened to open — which names the problem in a way
 * that helps nobody and does not mention reconnecting at all.
 *
 * Dismissable on purpose. The rest of the app still works on the data already synced, and a
 * seller who wants to look around before re-authorising should be allowed to. It returns
 * next session rather than being snoozed for days: unlike an optional feature prompt, this
 * one describes an account that is actively broken and getting staler by the day.
 */

const DISMISS_KEY = "reconnect_prompt_dismissed_session";

interface NeedsReconnect {
  credential_type: string;
  marketplace: string;
  marketplace_id: string;
  since: number;
}

const ReconnectPromptModal = () => {
  const navigate = useNavigate();
  const [items, setItems] = useState<NeedsReconnect[]>([]);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      // sessionStorage, not localStorage: "not now" should last the visit, not forever.
      try {
        if (sessionStorage.getItem(DISMISS_KEY) === "1") return;
      } catch { /* private window — just show it */ }

      const res = (await MakeApiCall("onboarding/status", "get", null, true)) as any;
      const list: NeedsReconnect[] = res?.data?.data?.needsReconnect ?? [];
      if (cancelled || !list.length) return;
      setItems(list);
      setOpen(true);
    })();
    return () => { cancelled = true; };
  }, []);

  const dismiss = () => {
    try { sessionStorage.setItem(DISMISS_KEY, "1"); } catch { /* nothing to do */ }
    setOpen(false);
  };

  const reconnect = () => {
    dismiss();
    navigate("/setting?tab=accounts&reconnect=1");
  };

  // "Advertising" and "Seller Central" are what the seller sees in Amazon, not our column
  // names. Listed so they know which authorisation to approve, when they have several.
  const label = (t: string) => (t === "SP-API" ? "Amazon Seller Central" : "Amazon Advertising");
  const names = [...new Set(items.map((i) => label(i.credential_type)))];
  const markets = [...new Set(items.map((i) => i.marketplace).filter(Boolean))];

  return (
    <Modal
      open={open}
      onCancel={dismiss}
      width={560}
      maskClosable={false}
      title="Reconnect your Amazon account"
      footer={[
        <button key="later" className="btn btn-light me-2" onClick={dismiss}>
          Not now
        </button>,
        <button key="go" className="btn btn-primary" onClick={reconnect}>
          Reconnect now
        </button>,
      ]}
    >
      <p className="fs-7 mb-4">
        Amazon has stopped accepting our connection to{" "}
        <strong>{names.join(" and ")}</strong>
        {markets.length ? <> for <strong>{markets.join(", ")}</strong></> : null}.
        This usually happens when the connection is removed in Seller Central, or after a
        long stretch without being used.
      </p>

      <div className="alert alert-warning py-3 px-4 fs-8 mb-4">
        Until you reconnect, nothing new will sync — no fresh sales or campaign data, and
        no rules, bid changes or reports. Everything already synced stays where it is.
      </div>

      <p className="text-muted fs-8 mb-0">
        Reconnecting takes a minute and signs you in through Amazon. You can carry on
        looking around first — we'll ask again next time you sign in.
      </p>
    </Modal>
  );
};

export default ReconnectPromptModal;
