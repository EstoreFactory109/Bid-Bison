import { Modal, Radio } from "antd";
import moment from "moment";
import { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../../config";

type When = "period_end" | "now";

/**
 * Admin "Cancel subscription" for a customer on a live plan (Paid, Trial, Past due,
 * or the ESF Pro plan). The admin picks when it ends. The ESF Pro plan has no billing
 * period, so it can only end now; a plan already set to end at period end can only
 * be ended sooner.
 */
export default function CancelSubscriptionModal({
  user,
  onClose,
  onDone,
}: {
  user: any | null;
  onClose: () => void;
  onDone: () => void;
}) {
  const isEsfPro = !!user?.managed_plan_at;
  const alreadyEnding = user?.stripe_status === "canceling";
  const isTrial = user?.stripe_status === "trialing";
  const periodEndAllowed = !isEsfPro && !alreadyEnding;

  const [when, setWhen] = useState<When>("period_end");
  const [sending, setSending] = useState(false);

  useEffect(() => {
    setWhen(periodEndAllowed ? "period_end" : "now");
    setSending(false);
  }, [user?.id, periodEndAllowed]);

  const endDate = user?.stripe_renewal_date
    ? moment(user.stripe_renewal_date * 1000).format("MMM D, YYYY")
    : null;

  const submit = async () => {
    setSending(true);
    try {
      const response = await MakeApiCall(
        `admin/users/${user.id}/cancel-subscription`,
        "post",
        { when },
        true
      );
      if (response?.status) {
        DisplayNotification("success", "Success", response?.message);
        onDone();
      } else {
        DisplayNotification("error", "Error", response?.message);
      }
    } finally {
      setSending(false);
    }
  };

  return (
    <Modal
      open={!!user}
      title={`Cancel subscription — ${user?.name ?? ""}`}
      onCancel={onClose}
      onOk={submit}
      okText={when === "now" ? "Cancel now" : "Cancel at period end"}
      okButtonProps={{ danger: true, loading: sending }}
      cancelText="Keep subscription"
      destroyOnClose
    >
      {isEsfPro ? (
        <p className="mb-0">
          This customer is on the <strong>Pro plan (paid to ESF)</strong>, which has no billing
          period. Cancelling ends it <strong>now</strong>: the account is locked until the
          customer subscribes through the app.
        </p>
      ) : (
        <Radio.Group value={when} onChange={(e) => setWhen(e.target.value)} className="d-flex flex-column gap-3">
          <Radio value="period_end" disabled={!periodEndAllowed}>
            <strong>At the end of the {isTrial ? "trial" : "billing period"}</strong>
            <div className="text-muted" style={{ fontSize: 12 }}>
              {alreadyEnding
                ? `Already set to end${endDate ? ` on ${endDate}` : ""}.`
                : `Keeps access${endDate ? ` until ${endDate}` : " until the period they paid for ends"}, then ends. Nothing more is charged.`}
            </div>
          </Radio>
          <Radio value="now">
            <strong>Immediately</strong>
            <div className="text-muted" style={{ fontSize: 12 }}>
              Ends right now and the account is locked. Unused paid time is not refunded automatically.
            </div>
          </Radio>
        </Radio.Group>
      )}
    </Modal>
  );
}
