import React from "react";
import { Tooltip } from "antd";

/**
 * A Sponsored Display bid that Amazon sets: the ad group has an Amazon cost control rule
 * (optimization rule) on, so Amazon refuses any bid change. The backend marks such rows with
 * `amazon_controls_bid` (and `goal_cpc` when it is known). Shared by the Keyword Report and the
 * Product & Audience Targeting page.
 */

export const AMAZON_SET_BID_TIP =
  "This ad group uses an Amazon cost control rule, so Amazon sets the bid. Change it in the Amazon console.";

export function isAmazonSetBid(record: any): boolean {
  return Number(record?.amazon_controls_bid ?? 0) === 1;
}

/** The note shown when some selected rows are left out of a bulk bid change. */
export function amazonSetBidSkippedNote(count: number): string {
  return count === 1
    ? "1 selected row is left out: Amazon sets its bid (cost control rule)."
    : `${count} selected rows are left out: Amazon sets their bids (cost control rule).`;
}

export default function AmazonSetBid({ goalCpc, currency }: { goalCpc?: number | string | null; currency?: string }) {
  const goal = goalCpc != null && Number(goalCpc) > 0 ? Number(goalCpc) : null;
  return (
    <Tooltip title={AMAZON_SET_BID_TIP}>
      <span data-testid="amazon-set-bid">
        <span className="fw-bold">Set by Amazon</span>
        {goal != null && (
          <span className="d-block text-muted fs-8">
            goal CPC {currency ?? ""}
            {goal.toFixed(2)}
          </span>
        )}
      </span>
    </Tooltip>
  );
}
