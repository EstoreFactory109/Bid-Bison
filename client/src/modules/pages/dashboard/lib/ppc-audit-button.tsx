import { FilePdfOutlined, FilePptOutlined } from "@ant-design/icons";
import { Button, Tooltip, message } from "antd";
import { useState } from "react";
import { DisplayNotification } from "../../../../config";
import { API_BASE_URL } from "../../../../core/api/endpointConfig";
import { getAuthToken } from "../../../../core/auth/tokenStorage";

interface Props {
  marketplaceId?: string | null;
  /** YYYY-MM-DD, the dashboard's current range. */
  startDate?: string;
  endDate?: string;
  /** "pdf" (default) or "deck": the same audit as a PowerPoint file. */
  format?: "pdf" | "deck";
}

/**
 * Downloads the PPC audit PDF for the dashboard's current date range. The endpoint needs the
 * session token in a header, so it is fetched and saved as a file rather than opened as a link.
 */
const PpcAuditButton = ({ marketplaceId, startDate, endDate, format = "pdf" }: Props) => {
  const isDeck = format === "deck";
  const [loading, setLoading] = useState(false);

  const download = async () => {
    if (!marketplaceId) return;
    const q = new URLSearchParams({ marketplace_id: marketplaceId });
    if (startDate) q.set("start_date", startDate);
    if (endDate) q.set("end_date", endDate);
    const { token } = getAuthToken();
    setLoading(true);
    // A large account's audit reads every search term of the period: about a minute the first
    // time (the same range is then kept 30 minutes on the server).
    const hide = message.loading("Building the PPC audit. On a large account this takes about a minute.", 0);
    try {
      const res = await fetch(`${API_BASE_URL}${isDeck ? "ppc-audit-deck-export" : "ppc-audit-export"}?${q.toString()}`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) {
        const body = await res.json().catch(() => null);
        DisplayNotification("error", "PPC audit", body?.message || "The audit could not be built.");
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const link = document.createElement("a");
      link.href = url;
      link.download = `ppc-audit_${startDate ?? "last-30-days"}_to_${endDate ?? ""}.${isDeck ? "pptx" : "pdf"}`;
      link.click();
      URL.revokeObjectURL(url);
    } catch {
      DisplayNotification("error", "PPC audit", "The audit could not be built.");
    } finally {
      hide();
      setLoading(false);
    }
  };

  return (
    <Tooltip title={isDeck ? "The same audit as a PowerPoint deck, one idea per slide, ready to show a client. Takes about a minute on a large account." : "A PDF audit of this date range: wasted spend, match types, budgets and what to do next. Takes about a minute on a large account."}>
      <Button icon={isDeck ? <FilePptOutlined /> : <FilePdfOutlined />} loading={loading} disabled={!marketplaceId} onClick={() => void download()}>
        {isDeck ? "PPC audit (slides)" : "PPC audit (PDF)"}
      </Button>
    </Tooltip>
  );
};

export default PpcAuditButton;
