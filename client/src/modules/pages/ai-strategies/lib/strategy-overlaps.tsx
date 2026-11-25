/**
 * "Campaigns in two strategies": every campaign that two or more switched-on AI strategies
 * run, or that an AI strategy and a Rule Book bid rule both set bids on (one strategy per
 * lever; they work against each other), with one click to choose the owner. "Keep in X" takes
 * the campaign out of the others (keeping a Rule Book rule takes it out of the AI strategies
 * only). A campaign Autopilot runs can only be kept in Autopilot: Bid Bison never takes it out
 * of Autopilot's strategy, since its next plan would put it back. Each change is in History
 * (not undoable there). Hidden when there is none. Shown on the AI Strategies and Rule Book pages.
 */
import { Alert, Button, Modal, Table, Tag } from "antd";
import React, { useCallback, useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

interface Row {
  campaign_id: string;
  campaign_name: string;
  strategies: Array<{ id: number; name: string; autopilot: boolean; kind?: "strategy" | "rule" }>;
}

export default function StrategyOverlaps({ marketplaceId, refreshKey, onChanged }: {
  marketplaceId: string;
  refreshKey?: unknown;
  onChanged?: () => void;
}) {
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    if (!marketplaceId || marketplaceId === "ALL") { setRows([]); return; }
    const res = await httpClient.get<any>("rule-presets/overlaps", { marketplace_id: marketplaceId }, true);
    setRows(res.status ? (res.data?.data?.records ?? []) : []);
  }, [marketplaceId]);

  useEffect(() => { void load(); }, [load, refreshKey]);

  const keep = async (row: Row, keepId: number) => {
    setBusy(`${row.campaign_id}:${keepId}`);
    const res = await httpClient.post<any>("rule-presets/overlaps/resolve", {
      marketplace_id: marketplaceId, campaign_id: row.campaign_id, keep_master_id: keepId,
    }, true);
    setBusy(null);
    if (res.status) {
      DisplayNotification("success", "Done", res.data?.message ?? "Saved.");
      await load();
      onChanged?.();
    } else {
      DisplayNotification("error", "Not changed", (res as { message?: string }).message);
    }
  };

  const choose = (row: Row, s: Row["strategies"][number]) => {
    const autopilot = row.strategies.find((x) => x.autopilot && x.id !== s.id);
    if (!autopilot) {
      void keep(row, s.id);
      return;
    }
    // The other strategy is Autopilot's: offer the opposite instead.
    Modal.confirm({
      title: "Autopilot runs this campaign too",
      content: `Bid Bison does not take campaigns out of Autopilot, because its next plan would put them back. ` +
        `You can take "${row.campaign_name}" out of "${s.name}" instead, so Autopilot alone runs it. ` +
        `To run it yourself, leave its product out of Autopilot on the Autopilot page.`,
      okText: `Take it out of "${s.name}"`,
      cancelText: "Cancel",
      onOk: () => keep(row, autopilot.id),
    });
  };

  if (!rows.length) return null;

  // A Rule Book bid rule in the list: the question is who sets the bids.
  const lever = rows.some((r) => r.strategies.some((s) => s.kind === "rule"));

  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginBottom: 16 }}
      message={lever
        ? `${rows.length} campaign${rows.length === 1 ? " has its" : "s have their"} bids set by more than one strategy or rule`
        : `${rows.length} campaign${rows.length === 1 ? " is" : "s are"} run by two or more AI strategies`}
      description={
        <div>
          <p style={{ marginBottom: 8 }}>
            {lever
              ? "They work against each other: one raises a bid the other lowers. Choose which should control each campaign's bids. The AI strategy or Rule Book rule you do not keep stops setting them. Rules for search terms, budgets and stock are not affected. This is recorded in History."
              : "They work against each other: one raises a bid the other lowers. Choose which strategy should run each one. The others stop running it. This is recorded in History."}
          </p>
          <Table<Row>
            size="small"
            rowKey="campaign_id"
            dataSource={rows}
            pagination={rows.length > 10 ? { pageSize: 10, size: "small" } : false}
            scroll={{ x: true }}
            columns={[
              { title: "Campaign", dataIndex: "campaign_name", render: (v: string) => <span style={{ wordBreak: "break-word" }}>{v}</span> },
              {
                title: "Keep it in",
                render: (_: unknown, r: Row) => (
                  <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                    {r.strategies.map((s) => (
                      <Button
                        key={s.id}
                        size="small"
                        loading={busy === `${r.campaign_id}:${s.id}`}
                        disabled={!!busy}
                        onClick={() => choose(r, s)}
                      >
                        Keep in {s.name}
                        {s.autopilot && <Tag color="purple" style={{ marginLeft: 6, marginRight: 0 }}>Autopilot</Tag>}
                        {s.kind === "rule" && <Tag color="blue" style={{ marginLeft: 6, marginRight: 0 }}>Rule Book</Tag>}
                      </Button>
                    ))}
                  </div>
                ),
              },
            ]}
          />
        </div>
      }
    />
  );
}
