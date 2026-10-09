import { Button, InputNumber, Modal, Table, Tag, Tooltip } from "antd";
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
    if (open) load();
  }, [open]);

  const subscribe = async () => {
    if (!userId) return;
    setBusy("subscribe");
    const res = await httpClient.post<any>("admin/ams/subscribe", { user_id: userId }, true);
    if (res.status) {
      const profiles = (res.data as any)?.data?.profiles ?? 0;
      DisplayNotification("success", "Subscribed", `Requested subscriptions for ${profiles} ad profile(s).`);
      await load();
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
    <Modal open={open} onCancel={onClose} footer={null} width={1000} title="Amazon Marketing Stream">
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
      <Table rowKey="id" size="small" loading={loading} dataSource={rows} columns={columns as any} pagination={{ pageSize: 20 }} scroll={{ x: "max-content" }} />
    </Modal>
  );
};

export default AmsModal;
