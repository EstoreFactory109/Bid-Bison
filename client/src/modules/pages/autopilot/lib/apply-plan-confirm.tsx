import { Checkbox, Popconfirm } from "antd";
import React, { useState } from "react";

/**
 * The one Apply confirmation for a waiting plan (the review dialog, the plan table and the banner
 * all use it). "Apply the next plans by themselves" (Dec 2026) is the seller's own choice to stop
 * being asked: the server switches the account to "Do it for me" once this plan is live
 * (POST autopilot/plans/:id/activate { auto_next }). Unticked = Ask me first, as before.
 */
export const ApplyPlanConfirm = ({
  onApply,
  children,
}: {
  onApply: (autoNext: boolean) => void;
  children: React.ReactElement;
}) => {
  const [autoNext, setAutoNext] = useState(false);
  return (
    <Popconfirm
      title="Apply this plan?"
      description={
        <div style={{ maxWidth: 320 }}>
          <div className="mb-2">The strategies in it start managing bids on your campaigns.</div>
          <Checkbox checked={autoNext} onChange={(e) => setAutoNext(e.target.checked)}>
            Apply the next plans by themselves too
          </Checkbox>
          {autoNext && (
            <div className="fs-8 text-muted mt-1">
              Autopilot switches to &quot;Do it for me&quot; and stops asking. You can switch back any time in Change settings.
            </div>
          )}
        </div>
      }
      okText="Apply"
      onConfirm={() => onApply(autoNext)}
      onOpenChange={(open) => { if (!open) setAutoNext(false); }}
    >
      {children}
    </Popconfirm>
  );
};
