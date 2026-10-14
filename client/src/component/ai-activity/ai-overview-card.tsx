import { Tabs } from "antd";
import { useState } from "react";
import AiScoreboard from "./ai-scoreboard";
import AiTimeline from "./ai-timeline";
import CheckReportCard from "./check-report-card";
import { inText, useAiSummary } from "./use-ai-summary";

/**
 * Everything the AI is doing, in ONE card: the latest check, the results so far, and the
 * diary — as tabs, so a page that is really about something else (the seller's strategies)
 * is not pushed down by three stacked cards. Renders nothing when no AI strategy is on.
 */

type Key = "check" | "results" | "activity";

export default function AiOverviewCard({ marketplaceId }: { marketplaceId: string | null | undefined }) {
  const { summary } = useAiSummary(marketplaceId);
  const [tab, setTab] = useState<Key>("check");

  if (!marketplaceId || !summary?.active) return null;

  const status = summary.running
    ? "Analysing your account now…"
    : summary.next_check_at
      ? `Checks every 48 hours · next ${inText(summary.next_check_at)}`
      : "Checks every 48 hours";

  return (
    <div className="card">
      <div className="card-header border-0 pt-5 align-items-center flex-wrap gap-2">
        <div className="card-title d-flex align-items-center gap-3 m-0">
          <span
            className="rounded-circle flex-shrink-0"
            style={{ width: 10, height: 10, background: "#17c653", boxShadow: "0 0 0 4px rgba(23,198,83,.18)" }}
          />
          <span className="fw-bold fs-4">AI at work</span>
        </div>
        <span className="text-muted fs-7">{status}</span>
      </div>
      <div className="card-body pt-0">
        <Tabs
          activeKey={tab}
          onChange={(k) => setTab(k as Key)}
          destroyInactiveTabPane
          items={[
            { key: "check", label: "Latest check", children: <CheckReportCard marketplaceId={marketplaceId} embedded /> },
            { key: "results", label: "Results so far", children: <AiScoreboard marketplaceId={marketplaceId} embedded /> },
            { key: "activity", label: "Activity", children: <AiTimeline marketplaceId={marketplaceId} limit={15} /> },
          ]}
        />
      </div>
    </div>
  );
}
