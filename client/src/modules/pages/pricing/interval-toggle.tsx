import React from "react";
import { Segmented } from "antd";
import { BillingInterval, LivePlan, hasYearly } from "./plans-data";

interface IntervalToggleProps {
  livePlans: LivePlan[] | null | undefined;
  value: BillingInterval;
  onChange: (interval: BillingInterval) => void;
  className?: string;
}

/** Monthly / yearly switch. Renders nothing until Stripe offers a yearly price. */
const IntervalToggle = ({ livePlans, value, onChange, className }: IntervalToggleProps) => {
  if (!hasYearly(livePlans)) return null;
  return (
    <div className={className} style={{ display: "flex", justifyContent: "center", margin: "0 0 24px" }}>
      <Segmented
        size="large"
        value={value}
        onChange={(v) => onChange(v as BillingInterval)}
        options={[
          { label: "Monthly", value: "month" },
          { label: "Yearly · 2 months free", value: "year" },
        ]}
      />
    </div>
  );
};

export default IntervalToggle;
