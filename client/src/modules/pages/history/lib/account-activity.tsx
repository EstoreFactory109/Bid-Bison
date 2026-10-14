import { Button } from "antd";
import {
  ApiOutlined,
  CloudSyncOutlined,
  DisconnectOutlined,
  RobotOutlined,
  SettingOutlined,
  ThunderboltOutlined,
} from "@ant-design/icons";
import type { ReactNode } from "react";
import { useNavigate } from "react-router-dom";
import { dayHeading } from "./describe";

export type ActivityKind = "connected" | "disconnected" | "sync" | "strategy" | "rule" | "autopilot";

export interface ActivityItem {
  at: number;
  kind: ActivityKind;
  title: string;
  detail: string | null;
}

const LOOK: Record<ActivityKind, { icon: ReactNode; tone: string }> = {
  connected:    { icon: <ApiOutlined />,         tone: "success" },
  disconnected: { icon: <DisconnectOutlined />,  tone: "secondary" },
  sync:         { icon: <CloudSyncOutlined />,   tone: "info" },
  strategy:     { icon: <ThunderboltOutlined />, tone: "primary" },
  rule:         { icon: <SettingOutlined />,     tone: "primary" },
  autopilot:    { icon: <RobotOutlined />,       tone: "primary" },
};

const timeOf = (unix: number): string =>
  new Date(unix * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

/**
 * Shown on History when the chosen period has no changes to the seller's ads: what Bid Bison
 * did on the account instead (connected, synced data, set up strategies, Autopilot's diary).
 * When nothing is managing the account, it says so and offers the two ways to start.
 */
export default function AccountActivity({
  items,
  hasActiveStrategy,
}: {
  items: ActivityItem[];
  hasActiveStrategy: boolean;
}) {
  const navigate = useNavigate();

  const groups: Array<{ heading: string; rows: ActivityItem[] }> = [];
  for (const it of items) {
    const heading = dayHeading(it.at);
    const last = groups[groups.length - 1];
    if (last && last.heading === heading) last.rows.push(it);
    else groups.push({ heading, rows: [it] });
  }

  return (
    <div>
      <div className="notice d-flex bg-light-primary rounded border-primary border border-dashed p-5 mb-6">
        <div className="d-flex flex-column flex-grow-1">
          <span className="fw-bold fs-5 text-gray-900 mb-1">
            {hasActiveStrategy
              ? "No changes to your ads in this period yet."
              : "Nothing is changing your ads yet."}
          </span>
          <span className="text-gray-700 fs-6">
            {hasActiveStrategy
              ? "Your strategies are watching your campaigns. Every bid or budget they change will show up here, with an Undo."
              : "Start an AI Strategy or turn on Autopilot, and every change Bid Bison makes will show up here, with an Undo."}
          </span>
          {!hasActiveStrategy && (
            <div className="d-flex gap-3 mt-4 flex-wrap">
              <Button type="primary" onClick={() => navigate("/ai-strategies")}>Start an AI Strategy</Button>
              <Button onClick={() => navigate("/automation/autopilot")}>Turn on Autopilot</Button>
            </div>
          )}
        </div>
      </div>

      {items.length > 0 && (
        <>
          <div className="fw-bold fs-5 text-gray-900 mb-4">What Bid Bison has been doing on your account</div>
          {groups.map((g) => (
            <div key={g.heading} className="mb-6">
              <div className="text-uppercase text-muted fw-bold fs-7 mb-3">{g.heading}</div>
              <div className="border border-gray-300 rounded">
                {g.rows.map((it, idx) => {
                  const look = LOOK[it.kind];
                  return (
                    <div
                      key={`${it.kind}-${it.at}-${idx}`}
                      className={`d-flex align-items-center gap-4 px-5 py-4${idx === g.rows.length - 1 ? "" : " border-bottom border-gray-300"}`}
                    >
                      <div className={`symbol symbol-40px flex-shrink-0`}>
                        <span className={`symbol-label bg-light-${look.tone} text-${look.tone} fs-3`}>{look.icon}</span>
                      </div>
                      <div className="d-flex flex-column flex-grow-1 min-w-0">
                        <span className="fw-semibold fs-6 text-gray-900">{it.title}</span>
                        {it.detail && <span className="text-muted fs-7 text-truncate">{it.detail}</span>}
                      </div>
                      <span className="text-muted fs-7 flex-shrink-0">{timeOf(it.at)}</span>
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </>
      )}
    </div>
  );
}
