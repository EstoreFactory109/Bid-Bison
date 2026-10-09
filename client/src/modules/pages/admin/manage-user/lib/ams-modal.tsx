import { Button, InputNumber, Modal, Progress, Table, Tabs, Tag, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { httpClient } from "../../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../../config";

/**
 * Admin view of Amazon Marketing Stream subscriptions — the hourly feed behind the
 * day-parting autopilot. Subscribe a pilot user, and see whether data is actually arriving.
 */

const STATUS_COLOR: Record<string, string> = {
  ACTIVE: "success",
  PENDING: "processing",
  FAILED: "error",
  ARCHIVED: "default",
};

const AmsModal = ({ open, onClose }: { open: boolean; onClose: () => void }) => {
  const [rows, setRows] = useState<any[]>([]);
  const [info, setInfo] = useState<{ enabled?: boolean; destinations_configured?: string[] }>({});
  const [loading, setLoading] = useState(false);
  const [userId, setUserId] = useState<number | null>(null);
  const [busy, setBusy] = useState<"" | "subscribe" | "reconcile">("");
  const [accounts, setAccounts] = useState<any[]>([]);
  const [accountsLoading, setAccountsLoading] = useState(false);

  const loadAccounts = async () => {
    setAccountsLoading(true);
    const res = await httpClient.get<any>("admin/ams/overview", undefined, true);
    const list = res.status ? (res.data as any)?.data?.accounts : [];
    setAccounts(Array.isArray(list) ? list : []);
    setAccountsLoading(false);
  };

  const load = async () => {
    setLoading(true);
    const res = await httpClient.get<any>("admin/ams/subscriptions", undefined, true);
    if (res.status) {
      const data = (res.data as any)?.data ?? {};
      setRows(Array.isArray(data.subscriptions) ? data.subscriptions : []);
      setInfo({ enabled: data.enabled, destinations_configured: data.destinations_configured });
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setLoading(false);
  };

  useEffect(() => {
    if (open) { load(); loadAccounts(); }
  }, [open]);

  const subscribe = async () => {
    if (!userId) return;
    setBusy("subscribe");
    const res = await httpClient.post<any>("admin/ams/subscribe", { user_id: userId }, true);
    if (res.status) {
      const profiles = (res.data as any)?.data?.profiles ?? 0;
      DisplayNotification("success", "Subscribed", `Requested subscriptions for ${profiles} ad profile(s).`);
      await Promise.all([load(), loadAccounts()]);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setBusy("");
  };

  const reconcile = async () => {
    setBusy("reconcile");
    const res = await httpClient.post<any>("admin/ams/reconcile", {}, true);
    if (res.status) {
      const d = (res.data as any)?.data ?? {};
      DisplayNotification("success", "Refreshed", `Checked ${d.checked ?? 0}, updated ${d.changed ?? 0}.`);
      await load();
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setBusy("");
  };

  const PLAN_COLOR: Record<string, string> = { applied: "success", staged: "processing", failed: "error" };
  const accountColumns = [
    {
      title: "Account", width: 200,
      render: (_: unknown, r: any) => (
        <div>
          <div className="fw-bold">{r.user_name ?? "—"} <span className="text-muted fs-8">#{r.user_id}</span></div>
          <div className="text-muted fs-8">{r.user_email}</div>
          {!r.allowed && <Tag color="warning" className="mt-1">not on AMS_ALLOWED_USER_IDS</Tag>}
        </div>
      ),
    },
    { title: "Marketplace", dataIndex: "marketplace", width: 120 },
    {
      title: "Feed", width: 170,
      render: (_: unknown, r: any) => (
        <div className="d-flex flex-column gap-1">
          {(r.datasets ?? []).map((d: any) => (
            <Tooltip key={d.dataset} title={d.last_error || (d.last_message_at ? `last data ${new Date(d.last_message_at * 1000).toLocaleString()}` : "no data yet")}>
              <Tag className="m-0" color={STATUS_COLOR[d.status] ?? "default"}>{d.dataset} · {d.status}</Tag>
            </Tooltip>
          ))}
        </div>
      ),
    },
    {
      title: "Hourly data", width: 170,
      render: (_: unknown, r: any) => (
        <div>
          <Progress size="small" percent={Math.min(100, Math.round(((r.data_days ?? 0) / (r.required_days || 14)) * 100))}
            format={() => `${r.data_days ?? 0}/${r.required_days ?? 14}d`} />
          <div className="text-muted fs-8">
            {r.rows_24h ?? 0} rows in 24h{r.latest_hour ? ` · newest ${r.latest_hour.slice(5, 16)} UTC` : ""}
          </div>
        </div>
      ),
    },
    {
      title: "Autopilot / day parting", width: 170,
      render: (_: unknown, r: any) => (
        <div className="d-flex flex-column gap-1">
          <Tag className="m-0" color={r.autopilot_paused ? "warning" : r.autopilot_mode === "off" ? "default" : "blue"}>
            Autopilot: {r.autopilot_paused ? "paused" : r.autopilot_mode}
          </Tag>
          <Tag className="m-0" color={r.dayparting_enabled ? "purple" : "default"}>
            Day parting: {r.dayparting_enabled ? "on" : "off"}
          </Tag>
          {r.dayparting_enabled && r.bid_ceiling == null && <Tag className="m-0" color="error">no bid ceiling</Tag>}
        </div>
      ),
    },
    {
      title: "Latest plan", width: 200,
      render: (_: unknown, r: any) => r.latest_plan ? (
        <Tooltip title={r.latest_plan.error || ""}>
          <div>
            <Tag color={PLAN_COLOR[r.latest_plan.status] ?? "default"}>{r.latest_plan.status}</Tag>
            <span className="fs-8">{r.latest_plan.campaigns} campaign(s)</span>
            <div className="text-muted fs-8">{r.latest_plan.created_at ? new Date(r.latest_plan.created_at * 1000).toLocaleString() : ""}</div>
          </div>
        </Tooltip>
      ) : <span className="text-muted">none yet</span>,
    },
    { title: "Live schedules", dataIndex: "live_schedules", width: 110, render: (v: number) => v ?? 0 },
  ];

  const columns = [
    { title: "User", dataIndex: "user_id", width: 70 },
    { title: "Marketplace", dataIndex: "marketplace_id", width: 150 },
    { title: "Profile", dataIndex: "profile_id", width: 140 },
    { title: "Dataset", dataIndex: "dataset_id", width: 130 },
    {
      title: "Status", dataIndex: "status", width: 120,
      render: (v: string, r: any) => (
        <Tooltip title={r.last_error || ""}>
          <Tag color={STATUS_COLOR[v] ?? "default"}>{v}</Tag>
        </Tooltip>
      ),
    },
    {
      title: "Last data", dataIndex: "last_message_at", width: 170,
      render: (v: number) => (v ? new Date(v * 1000).toLocaleString() : <span className="text-muted">none yet</span>),
    },
    {
      title: "Advertiser", dataIndex: "advertiser_id", width: 130,
      render: (v: string) => v || <Tooltip title="Learned from the first record that arrives."><span className="text-muted">—</span></Tooltip>,
    },
  ];

  return (
    <Modal open={open} onCancel={onClose} footer={null} width={1200} title="Amazon Marketing Stream">
      {info.enabled === false && (
        <div className="alert alert-warning fs-7 mb-4">AMS_ENABLED is not true on this server — nothing will be subscribed or polled.</div>
      )}
      {info.enabled && !info.destinations_configured?.length && (
        <div className="alert alert-warning fs-7 mb-4">No SQS destinations configured (AMS_DESTINATIONS).</div>
      )}
      <div className="d-flex flex-wrap align-items-center gap-3 mb-4">
        <InputNumber placeholder="User id" min={1} value={userId} onChange={(v) => setUserId(v as number)} />
        <Button type="primary" onClick={subscribe} loading={busy === "subscribe"} disabled={!userId}>Subscribe user</Button>
        <Button onClick={reconcile} loading={busy === "reconcile"}>Refresh status from Amazon</Button>
        <span className="text-muted fs-8">
          Regions configured: {info.destinations_configured?.join(", ") || "none"}
        </span>
      </div>
      <Tabs
        items={[
          {
            key: "accounts",
            label: "Accounts",
            children: (
              <>
                <div className="text-muted fs-8 mb-3">
                  One row per subscribed account. For the per-hour reasons and before/after results, use
                  Switch Account and open Autopilot → Plans → Day parting → Monitor.
                </div>
                <Table rowKey={(r: any) => `${r.user_id}-${r.marketplace_id}`} size="small" loading={accountsLoading}
                  dataSource={accounts} columns={accountColumns as any} pagination={false} scroll={{ x: "max-content" }} />
              </>
            ),
          },
          {
            key: "subscriptions",
            label: "Subscriptions",
            children: (
              <Table rowKey="id" size="small" loading={loading} dataSource={rows} columns={columns as any} pagination={{ pageSize: 20 }} scroll={{ x: "max-content" }} />
            ),
          },
        ]}
      />
    </Modal>
  );
};

export default AmsModal;
