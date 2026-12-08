/**
 * "Campaigns in two strategies": every campaign that two or more switched-on AI strategies
 * run, or that an AI strategy and a Rule Book bid rule both set bids on (one strategy per
 * lever; they work against each other), with one click to choose the owner. "Keep in X" takes
 * the campaign out of the others (keeping a Rule Book rule takes it out of the AI strategies
 * only). A campaign Autopilot runs can only be kept in Autopilot: Bid Bison never takes it out
 * of Autopilot's strategy, since its next plan would put it back. Each change is in History
 * (not undoable there). Hidden when there is none. Shown on the AI Strategies and Rule Book pages.
 * Many at once: "Keep all N in X" per group of campaigns with the same owners, or tick campaigns
 * in the table and "Keep selected in X" (an owner every ticked campaign is in). Both preview on
 * the server first and write only after the confirm.
 */
import { Alert, Button, Modal, Table, Tag } from "antd";
import React, { useCallback, useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

type Owner = { id: number; name: string; autopilot: boolean; kind?: "strategy" | "rule" };

interface Row {
  campaign_id: string;
  campaign_name: string;
  strategies: Owner[];
}

/** Campaigns that share exactly the same owners: one "Keep all N in X" choice for them. */
export interface OverlapGroup {
  key: string;
  owners: Owner[];
  campaignIds: string[];
}

/** POST rule-presets/overlaps/resolve-all answer (a preview when dry_run). */
interface KeepAllSummary {
  dry_run: boolean;
  keep: { id: number; name: string; kind: "strategy" | "rule" };
  campaigns: number;
  /** The campaigns the preview would move (the confirm sends exactly these). */
  campaign_ids?: string[];
  from: Array<{ id: number; name: string; kind: "strategy" | "rule"; campaigns: number; switched_off: boolean }>;
  skipped: { autopilot: number; not_in_keep: number; no_overlap: number };
  message: string;
}

/** Groups of 2+ campaigns with the same owners, largest first. */
export function overlapGroups(rows: Row[]): OverlapGroup[] {
  const groups = new Map<string, OverlapGroup>();
  for (const r of rows) {
    const owners = [...r.strategies].sort((a, b) => a.id - b.id);
    const key = owners.map((o) => o.id).join(",");
    const g = groups.get(key) ?? { key, owners, campaignIds: [] };
    g.campaignIds.push(r.campaign_id);
    groups.set(key, g);
  }
  return [...groups.values()].filter((g) => g.campaignIds.length > 1).sort((a, b) => b.campaignIds.length - a.campaignIds.length);
}

/** Which owners a whole group may be kept in: only Autopilot's when Autopilot is one of them. */
export function keepChoices(g: OverlapGroup): Owner[] {
  const autopilot = g.owners.filter((o) => o.autopilot);
  return autopilot.length ? autopilot : g.owners;
}

/**
 * Which owners the selected campaigns can all be kept in: an owner every selected campaign is
 * in. When Autopilot runs any of them, only Autopilot's (Bid Bison never takes a campaign out
 * of Autopilot). No choice comes with a note saying why.
 */
export function selectionChoices(rows: Row[], selectedIds: string[]): { choices: Owner[]; note: string } {
  const picked = rows.filter((r) => selectedIds.includes(r.campaign_id));
  if (!picked.length) return { choices: [], note: "" };
  let common = picked[0]!.strategies;
  for (const r of picked.slice(1)) common = common.filter((o) => r.strategies.some((x) => x.id === o.id));
  const autopilotRuns = picked.some((r) => r.strategies.some((o) => o.autopilot));
  const choices = (autopilotRuns ? common.filter((o) => o.autopilot) : common).sort((a, b) => a.id - b.id);
  if (choices.length) return { choices, note: "" };
  return {
    choices,
    note: autopilotRuns
      ? "Autopilot runs some of these. They can only stay in Autopilot, so select the Autopilot ones on their own."
      : "These are not all in the same strategy or rule. Select campaigns that share one.",
  };
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const ownerLabel = (o: { name: string; kind?: string }) => `${o.kind === "rule" ? "Rule Book rule" : "AI strategy"} "${o.name}"`;

/** What the confirm dialog says, from the server's preview. */
export function keepAllLines(s: KeepAllSummary): string[] {
  const lines = s.from.map((f) =>
    `${plural(f.campaigns, "campaign", "campaigns")} will be taken out of ${ownerLabel(f)}.` +
    (f.switched_off ? " It will have no campaigns left and will be switched off." : ""));
  const skipped = s.skipped.autopilot + s.skipped.not_in_keep + s.skipped.no_overlap;
  if (s.skipped.autopilot) lines.push(`${plural(s.skipped.autopilot, "campaign stays", "campaigns stay")} as it is: Autopilot runs it and Bid Bison does not take campaigns out of Autopilot.`);
  if (skipped - s.skipped.autopilot) lines.push(`${plural(skipped - s.skipped.autopilot, "campaign has", "campaigns have")} changed since the page loaded and will be left alone.`);
  lines.push("No bid is changed on Amazon now. From the next AI check, only " + ownerLabel(s.keep) + " sets the bids of these campaigns.");
  lines.push("Each campaign moved is recorded in History. This cannot be undone from History.");
  return lines;
}

/**
 * The rows a page shows, and its title. AI Strategies: every campaign two owners set the bids of
 * (an AI strategy is always one of them). Rule Book: only those where a Rule Book rule is one of
 * them; two AI strategies on one campaign are not the Rule Book's business and showing them there
 * read as if a rule were involved.
 */
export function overlapView(all: Row[], page: "strategies" | "rules"): { rows: Row[]; title: string; text: string } {
  const withRule = (r: Row) => r.strategies.some((s) => s.kind === "rule");
  const rows = page === "rules" ? all.filter(withRule) : all;
  const ruled = rows.filter(withRule).length;
  const both = rows.length - ruled;
  const n = (k: number, one: string, many: string) => `${k} campaign${k === 1 ? ` ${one}` : `s ${many}`}`;
  const parts = [
    both ? `${n(both, "is", "are")} run by two AI strategies` : "",
    ruled ? `${n(ruled, "has", "have")} bids set by both an AI strategy and a Rule Book rule` : "",
  ].filter(Boolean);
  return {
    rows,
    title: parts.join("; "),
    text: ruled
      ? "They work against each other: one raises a bid the other lowers. Choose which one controls each campaign's bids; the other stops setting them (search term, budget and stock rules are not affected). Recorded in History."
      : "They work against each other: one raises a bid the other lowers. Choose which strategy runs each campaign; the others stop running it. Recorded in History.",
  };
}

export default function StrategyOverlaps({ marketplaceId, refreshKey, onChanged, page = "strategies" }: {
  marketplaceId: string;
  refreshKey?: unknown;
  onChanged?: () => void;
  /** Which page it sits on (overlapView). */
  page?: "strategies" | "rules";
}) {
  const [allRows, setRows] = useState<Row[]>([]);
  const view = overlapView(allRows, page);
  const rows = view.rows;
  const [busy, setBusy] = useState<string | null>(null);
  const [selected, setSelected] = useState<string[]>([]);

  const load = useCallback(async () => {
    if (!marketplaceId || marketplaceId === "ALL") { setRows([]); return; }
    const res = await httpClient.get<any>("rule-presets/overlaps", { marketplace_id: marketplaceId }, true);
    const next: Row[] = res.status ? (res.data?.data?.records ?? []) : [];
    setRows(next);
    // A campaign no longer in two owners drops out of the selection.
    const still = new Set(next.map((r) => r.campaign_id));
    setSelected((ids) => ids.filter((id) => still.has(id)));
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

  const resolveAll = (ids: string[], keepId: number, dryRun: boolean) =>
    httpClient.post<any>("rule-presets/overlaps/resolve-all", {
      marketplace_id: marketplaceId, keep_master_id: keepId, campaign_ids: ids, dry_run: dryRun,
    }, true);

  // Preview first (nothing written), then ask, then the real run on the same campaigns.
  const keepAll = async (ids: string[], o: Owner, busyKey: string) => {
    setBusy(busyKey);
    const preview = await resolveAll(ids, o.id, true);
    setBusy(null);
    if (!preview.status) {
      DisplayNotification("error", "Not changed", (preview as { message?: string }).message);
      await load();
      return;
    }
    const s = preview.data?.data as KeepAllSummary;
    if (!s?.campaigns) {
      DisplayNotification("info", "Nothing to change", s?.message || "These campaigns are already run by one strategy.");
      await load();
      return;
    }
    // Only the campaigns the preview counted are sent; the buttons stay locked while it is open.
    const confirmIds = s.campaign_ids?.length ? s.campaign_ids : ids;
    setBusy(busyKey);
    Modal.confirm({
      title: `Keep ${plural(s.campaigns, "campaign", "campaigns")} only in "${s.keep.name}"?`,
      width: 560,
      content: <ul style={{ paddingLeft: 18, margin: 0 }}>{keepAllLines(s).map((l) => <li key={l} style={{ marginBottom: 4 }}>{l}</li>)}</ul>,
      okText: "Yes, keep them there",
      cancelText: "Cancel",
      onCancel: () => setBusy(null),
      onOk: async () => {
        try {
          const res = await resolveAll(confirmIds, o.id, false);
          if (res.status) { DisplayNotification("success", "Done", res.data?.message ?? "Saved."); setSelected([]); }
          else DisplayNotification("error", "Not changed", (res as { message?: string }).message);
          await load();
          if (res.status) onChanged?.();
        } finally {
          setBusy(null);
        }
      },
    });
  };

  if (!rows.length) return null;

  const groups = overlapGroups(rows);
  const picked = selectionChoices(rows, selected);

  return (
    <Alert
      type="warning"
      showIcon
      style={{ marginBottom: 0, padding: "10px 14px" }}
      message={<span style={{ fontWeight: 600 }}>{view.title}</span>}
      description={
        <div>
          <div className="fs-7" style={{ marginBottom: 8 }}>{view.text}</div>
          {groups.length > 0 && (
            <div style={{ marginBottom: 8 }}>
              <div className="fs-7" style={{ fontWeight: 600, marginBottom: 4 }}>Choose for many at once</div>
              {/* Many groups scroll inside a short box instead of pushing the page down. */}
              <div style={{ maxHeight: 96, overflowY: "auto" }}>
                {groups.map((g) => (
                  <div key={g.key} style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 4 }}>
                    <span className="fs-7" style={{ marginRight: 4 }}>
                      {g.campaignIds.length} campaigns in {g.owners.map((o) => `"${o.name}"`).join(" and ")}:
                    </span>
                    {keepChoices(g).map((o) => (
                      <Button
                        key={o.id}
                        size="small"
                        type="primary"
                        ghost
                        loading={busy === `group:${g.key}:${o.id}`}
                        disabled={!!busy}
                        onClick={() => void keepAll(g.campaignIds, o, `group:${g.key}:${o.id}`)}
                      >
                        Keep all {g.campaignIds.length} in {o.name}
                        {o.autopilot && <Tag color="purple" style={{ marginLeft: 6, marginRight: 0 }}>Autopilot</Tag>}
                        {o.kind === "rule" && <Tag color="blue" style={{ marginLeft: 6, marginRight: 0 }}>Rule Book</Tag>}
                      </Button>
                    ))}
                  </div>
                ))}
              </div>
              <div className="fs-7" style={{ fontWeight: 600, margin: "6px 0 0" }}>Or one campaign at a time</div>
            </div>
          )}
          {selected.length > 0 && (
            <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: 6, marginBottom: 8 }}>
              <span style={{ fontWeight: 600, marginRight: 4 }}>{selected.length} selected:</span>
              {picked.choices.map((o) => (
                <Button
                  key={o.id}
                  size="small"
                  type="primary"
                  loading={busy === `selected:${o.id}`}
                  disabled={!!busy}
                  onClick={() => void keepAll(selected, o, `selected:${o.id}`)}
                >
                  Keep selected in {o.name}
                  {o.autopilot && <Tag color="purple" style={{ marginLeft: 6, marginRight: 0 }}>Autopilot</Tag>}
                  {o.kind === "rule" && <Tag color="blue" style={{ marginLeft: 6, marginRight: 0 }}>Rule Book</Tag>}
                </Button>
              ))}
              {!picked.choices.length && <span>{picked.note}</span>}
              <Button size="small" type="link" disabled={!!busy} onClick={() => setSelected([])}>Clear</Button>
            </div>
          )}
          <Table<Row>
            size="small"
            rowKey="campaign_id"
            rowSelection={{
              selectedRowKeys: selected,
              preserveSelectedRowKeys: true,
              onChange: (keys) => setSelected(keys.map(String)),
            }}
            dataSource={rows}
            pagination={rows.length > 10 ? { pageSize: 10, size: "small", showSizeChanger: false } : false}
            // A short box that scrolls (header stays), so the warning does not fill the page.
            scroll={{ x: true, y: 200 }}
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
