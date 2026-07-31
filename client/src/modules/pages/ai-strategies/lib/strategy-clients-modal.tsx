import { Modal, Tag, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";

interface ClientStrategy {
  id: number;
  name: string;
  rule_status: string;
  marketplace_id: string;
  marketplace_name: string;
  campaign_count: number;
}

interface ClientDetail {
  clientId: number;
  clientName: string;
  email: string;
  status: "applied" | "not_applied" | "error";
  strategies: ClientStrategy[];
  error: string | null;
}

interface Props {
  show: boolean;
  onHide: () => void;
  presetKey: string | null;
  presetName?: string;
}

function StatBox({
  label,
  value,
  variant = "default",
}: {
  label: string;
  value: number;
  variant?: "success" | "warning" | "danger" | "default";
}) {
  const colorMap = {
    success: "#52c41a",
    warning: "#faad14",
    danger:  "#ff4d4f",
    default: "inherit",
  };
  return (
    <div
      className="border rounded p-3 text-center"
      style={{ minWidth: 88 }}
    >
      <div
        className="fs-2 fw-bold"
        style={{ color: colorMap[variant] }}
      >
        {value}
      </div>
      <div className="text-muted fs-8">{label}</div>
    </div>
  );
}

const StrategyClientsModal = ({
  show,
  onHide,
  presetKey,
  presetName,
}: Props) => {
  const [loading, setLoading] = useState(false);
  const [clients, setClients] = useState<ClientDetail[]>([]);

  useEffect(() => {
    if (show && presetKey) {
      fetchDetails();
    } else {
      setClients([]);
    }
  }, [show, presetKey]);

  const fetchDetails = async () => {
    setLoading(true);
    const prevTokenType = localStorage.getItem("token_type");
    localStorage.setItem("token_type", "main_token");
    try {
      const response: any = await MakeApiCall(
        `agency/broadcast/ai-strategy/client-details?preset_key=${encodeURIComponent(presetKey!)}`,
        "get",
        null,
        true
      );
      if (response?.status) {
        const d = response?.data?.data ?? response?.data;
        setClients(d?.clients ?? []);
      } else {
        DisplayNotification("error", "Error", response?.message || "Failed to load client details.");
      }
    } finally {
      localStorage.setItem("token_type", prevTokenType ?? "");
      setLoading(false);
    }
  };

  const applied    = clients.filter((c) => c.status === "applied").length;
  const notApplied = clients.filter((c) => c.status === "not_applied").length;
  const errors     = clients.filter((c) => c.status === "error").length;

  const title = presetName
    ? `Client Status — ${presetName}`
    : "Client Status";

  return (
    <Modal
      title={title}
      open={show}
      onCancel={onHide}
      footer={null}
      width={680}
      centered
      destroyOnClose
    >
      {loading ? (
        <div className="text-center py-12">
          <div className="spinner-border text-primary" role="status" />
        </div>
      ) : (
        <>
          {/* ── Summary stats ─────────────────────────── */}
          <div className="d-flex gap-3 flex-wrap mb-4">
            <StatBox label="Applied"     value={applied}    variant="success" />
            <StatBox label="Not applied" value={notApplied} variant="warning" />
            {errors > 0 && (
              <StatBox label="Error" value={errors} variant="danger" />
            )}
            <StatBox label="Total clients" value={clients.length} />
          </div>

          {/* ── Per-client list ───────────────────────── */}
          <div style={{ maxHeight: 460, overflowY: "auto" }}>
            {clients.length === 0 && !loading ? (
              <div className="text-center py-10 text-muted fs-7">
                No clients found.
              </div>
            ) : (
              clients.map((client) => (
                <div key={client.clientId} className="py-3 border-bottom">
                  {/* Client name + status badge */}
                  <div className="d-flex align-items-start justify-content-between mb-1">
                    <div>
                      <div className="fw-semibold fs-7">{client.clientName}</div>
                      <div className="text-muted fs-8">{client.email}</div>
                    </div>
                    {client.status === "applied" && (
                      <Tag color="success">Applied</Tag>
                    )}
                    {client.status === "not_applied" && (
                      <Tag color="default">Not applied</Tag>
                    )}
                    {client.status === "error" && (
                      <Tooltip title={client.error || "Unknown error"}>
                        <Tag color="error" style={{ cursor: "help" }}>
                          Error
                        </Tag>
                      </Tooltip>
                    )}
                  </div>

                  {/* Applied strategies breakdown */}
                  {client.status === "applied" &&
                    client.strategies.map((s) => (
                      <div
                        key={s.id}
                        className="d-flex align-items-center justify-content-between mt-2 px-3 py-2 rounded"
                        style={{
                          background: "var(--color-surface)",
                          border: "1px solid var(--color-border)",
                          fontSize: 12,
                        }}
                      >
                        <div>
                          <span className="text-muted me-2">{s.marketplace_name}</span>
                          <span>
                            {s.campaign_count} campaign
                            {s.campaign_count !== 1 ? "s" : ""}
                          </span>
                        </div>
                        <Tag
                          color={s.rule_status === "ACTIVE" ? "success" : "default"}
                          style={{ fontSize: 11, margin: 0 }}
                        >
                          {s.rule_status === "ACTIVE" ? "Active" : "Paused"}
                        </Tag>
                      </div>
                    ))}

                  {/* Zero campaigns note */}
                  {client.status === "applied" &&
                    client.strategies.every((s) => s.campaign_count === 0) && (
                      <div className="mt-1 text-warning fs-8">
                        Strategy applied but no campaigns found in the strategy's campaign list.
                      </div>
                    )}

                  {/* Not applied note */}
                  {client.status === "not_applied" && (
                    <div className="mt-1 text-muted fs-8">
                      Strategy has not been broadcast to this client yet.
                    </div>
                  )}

                  {/* Error detail */}
                  {client.status === "error" && client.error && (
                    <div
                      className="mt-2 p-2 rounded fs-8"
                      style={{
                        background: "rgba(255,77,79,0.08)",
                        border: "1px solid rgba(255,77,79,0.25)",
                        color: "#ff4d4f",
                      }}
                    >
                      {client.error}
                    </div>
                  )}
                </div>
              ))
            )}
          </div>
        </>
      )}
    </Modal>
  );
};

export default StrategyClientsModal;
