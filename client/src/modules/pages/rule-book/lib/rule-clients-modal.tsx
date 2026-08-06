import { Modal, Tag, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";

interface ClientRule {
  id: number;
  rule_status: string;
  marketplace_id: string;
  marketplace_name: string;
  campaign_count: number;
  advertising_type: string;
}

interface ClientDetail {
  clientId: number;
  clientName: string;
  email: string;
  status: "applied" | "not_applied" | "error";
  rules: ClientRule[];
  error: string | null;
  reason: string | null;
}

interface Props {
  show: boolean;
  onHide: () => void;
  ruleName: string | null;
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
    danger: "#ff4d4f",
    default: "inherit",
  };
  return (
    <div className="border rounded p-3 text-center" style={{ minWidth: 88 }}>
      <div className="fs-2 fw-bold" style={{ color: colorMap[variant] }}>
        {value}
      </div>
      <div className="text-muted fs-8">{label}</div>
    </div>
  );
}

const RuleClientsModal = ({ show, onHide, ruleName }: Props) => {
  const [loading, setLoading] = useState(false);
  const [clients, setClients] = useState<ClientDetail[]>([]);

  useEffect(() => {
    if (show && ruleName) {
      fetchDetails();
    } else {
      setClients([]);
    }
  }, [show, ruleName]);

  const fetchDetails = async () => {
    setLoading(true);
    const prevTokenType = localStorage.getItem("token_type");
    localStorage.setItem("token_type", "main_token");
    try {
      const response: any = await MakeApiCall(
        `agency/broadcast/rule/client-details?name=${encodeURIComponent(ruleName!)}`,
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

  const applied = clients.filter((c) => c.status === "applied").length;
  const notApplied = clients.filter((c) => c.status === "not_applied").length;
  const errors = clients.filter((c) => c.status === "error").length;

  return (
    <Modal
      title={ruleName ? `Client Status — ${ruleName}` : "Client Status"}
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
          <div className="d-flex gap-3 flex-wrap mb-4">
            <StatBox label="Applied" value={applied} variant="success" />
            <StatBox label="Not applied" value={notApplied} variant="warning" />
            {errors > 0 && <StatBox label="Error" value={errors} variant="danger" />}
            <StatBox label="Total clients" value={clients.length} />
          </div>

          <div style={{ maxHeight: 460, overflowY: "auto" }}>
            {clients.length === 0 && !loading ? (
              <div className="text-center py-10 text-muted fs-7">No clients found.</div>
            ) : (
              clients.map((client) => (
                <div key={client.clientId} className="py-3 border-bottom">
                  <div className="d-flex align-items-start justify-content-between mb-1">
                    <div>
                      <div className="fw-semibold fs-7">{client.clientName}</div>
                      <div className="text-muted fs-8">{client.email}</div>
                    </div>
                    {client.status === "applied" && <Tag color="success">Applied</Tag>}
                    {client.status === "not_applied" && (
                      <Tooltip title={client.reason || "Rule has not been broadcast to this client yet."}>
                        <Tag color="warning" style={{ cursor: "help" }}>Not applied</Tag>
                      </Tooltip>
                    )}
                    {client.status === "error" && (
                      <Tooltip title={client.error || "Unknown error"}>
                        <Tag color="error" style={{ cursor: "help" }}>Error</Tag>
                      </Tooltip>
                    )}
                  </div>

                  {client.status === "applied" &&
                    client.rules.map((r) => (
                      <div
                        key={r.id}
                        className="d-flex align-items-center justify-content-between mt-2 px-3 py-2 rounded"
                        style={{
                          background: "var(--color-surface)",
                          border: "1px solid var(--color-border)",
                          fontSize: 12,
                        }}
                      >
                        <div>
                          <Tag
                            color={
                              r.advertising_type === "SPONSORED_PRODUCTS"
                                ? "gold"
                                : r.advertising_type === "SPONSORED_DISPLAY"
                                ? "green"
                                : r.advertising_type === "SPONSORED_BRANDS"
                                ? "geekblue"
                                : "purple"
                            }
                            style={{ fontSize: 11, marginRight: 6 }}
                          >
                            {r.advertising_type?.replaceAll("_", " ")}
                          </Tag>
                          <span className="text-muted me-2">{r.marketplace_name}</span>
                          <span>
                            {r.campaign_count} campaign{r.campaign_count !== 1 ? "s" : ""}
                          </span>
                        </div>
                        <Tag
                          color={r.rule_status === "ACTIVE" ? "success" : "default"}
                          style={{ fontSize: 11, margin: 0 }}
                        >
                          {r.rule_status === "ACTIVE" ? "Active" : "Paused"}
                        </Tag>
                      </div>
                    ))}

                  {client.status === "not_applied" && (
                    <div
                      className="mt-2 p-2 rounded fs-8"
                      style={{
                        background: "rgba(250,173,20,0.08)",
                        border: "1px solid rgba(250,173,20,0.25)",
                        color: "var(--color-text-secondary, #b8860b)",
                      }}
                    >
                      {client.reason || "Rule has not been broadcast to this client yet."}
                    </div>
                  )}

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

export default RuleClientsModal;
