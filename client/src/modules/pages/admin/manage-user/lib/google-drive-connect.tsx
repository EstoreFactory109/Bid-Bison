import React, { useCallback, useEffect, useState } from "react";
import { Popconfirm, Tooltip } from "antd";
import { MakeApiCall } from "../../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../../config";

/**
 * Manage Users admin row: connect the Google Drive that keeps the weekly report PDF sent to
 * each seller. "Connect" sends the admin to Google; Google sends them back to
 * /google-drive-callback, which finishes the connection (see google-drive-callback.tsx).
 */

interface DriveStatus {
  client_configured: boolean;
  connected: boolean;
  source: "admin" | "env" | null;
  account_email: string | null;
  connected_at: number | null;
  redirect_uri: string;
  needs_reconnect: boolean;
}

/** MakeApiCall wraps `{ data }` once more, so the payload is at data.data. */
const payload = <T,>(response: { data?: unknown }): T | undefined =>
  ((response?.data as any)?.data ?? response?.data) as T | undefined;

export default function GoogleDriveConnect() {
  const [status, setStatus] = useState<DriveStatus | null>(null);
  const [busy, setBusy] = useState<"connect" | "test" | "folder" | "disconnect" | null>(null);

  const load = useCallback(async () => {
    const response = await MakeApiCall("admin/google-drive", "get", null, true);
    if (response?.status) setStatus(payload<DriveStatus>(response) ?? null);
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const connect = async () => {
    setBusy("connect");
    const response = await MakeApiCall("admin/google-drive/connect-url", "post", {}, true);
    const url = payload<{ url: string }>(response)?.url;
    if (response?.status && url) {
      window.location.href = url;
      return;
    }
    setBusy(null);
    DisplayNotification("error", "Error", response?.message || "Could not start the Google sign-in");
  };

  const test = async () => {
    setBusy("test");
    const response = await MakeApiCall("admin/google-drive/test", "post", {}, true);
    setBusy(null);
    const data = payload<{ folder_url: string; file_name: string }>(response);
    if (response?.status && data) {
      DisplayNotification("success", "Test file saved", `"${data.file_name}" was saved in the weekly emails folder.`);
      window.open(data.folder_url, "_blank", "noopener");
    } else {
      DisplayNotification("error", "Error", response?.message || "The test upload failed");
    }
  };

  const openFolder = async () => {
    setBusy("folder");
    const response = await MakeApiCall("admin/google-drive/folder", "get", null, true);
    setBusy(null);
    const url = payload<{ folder_url: string | null }>(response)?.folder_url;
    if (response?.status && url) window.open(url, "_blank", "noopener");
    else DisplayNotification("error", "Error", response?.message || "Could not open the folder");
  };

  const disconnect = async () => {
    setBusy("disconnect");
    const response = await MakeApiCall("admin/google-drive", "delete", null, true);
    setBusy(null);
    if (response?.status) {
      DisplayNotification("success", "Disconnected", "Weekly emails are no longer saved to that Google Drive.");
      load();
    } else {
      DisplayNotification("error", "Error", response?.message || "Could not disconnect Google Drive");
    }
  };

  if (!status) return null;

  const link = (label: string, onClick: () => void, key: typeof busy) => (
    <span
      className="fw-semibold fs-8 text-primary"
      style={{ cursor: busy ? "default" : "pointer", opacity: busy && busy !== key ? 0.5 : 1 }}
      onClick={() => !busy && onClick()}
    >
      {busy === key ? "…" : label}
    </span>
  );

  if (!status.client_configured && !status.connected) {
    return (
      <Tooltip title="Set GDRIVE_CLIENT_ID and GDRIVE_CLIENT_SECRET on the server, then connect here.">
        <span className="fw-semibold fs-8 text-gray-500">Google Drive: not set up</span>
      </Tooltip>
    );
  }

  if (!status.connected || status.needs_reconnect) {
    return (
      <Tooltip
        title={
          status.needs_reconnect
            ? "The saved Google sign-in can no longer be read. Connect again."
            : "Save the weekly report PDF sent to each seller in Google Drive, one folder per brand and week."
        }
      >
        <div className="d-flex align-items-center gap-2">
          <span className="fw-semibold fs-8 text-gray-700">Google Drive</span>
          <button
            type="button"
            className="btn btn-sm btn-light-primary py-1 px-3 fs-8"
            disabled={busy !== null}
            onClick={connect}
          >
            {busy === "connect" ? "Opening Google…" : status.needs_reconnect ? "Reconnect Google Drive" : "Connect Google Drive"}
          </button>
        </div>
      </Tooltip>
    );
  }

  const who =
    status.source === "admin"
      ? status.account_email || "a Google account"
      : "server settings";

  return (
    <div className="d-flex flex-wrap align-items-center gap-2">
      <Tooltip title="Each seller's weekly report PDF is saved here, one folder per brand and week.">
        <span className="fw-semibold fs-8 text-gray-700">
          <i className="ki-outline ki-check-circle text-success fs-7 me-1" />
          Google Drive: {who}
        </span>
      </Tooltip>
      {link("Open folder", openFolder, "folder")}
      {link("Test", test, "test")}
      {status.source === "admin" && status.client_configured && link("Switch account", connect, "connect")}
      {status.source === "admin" && (
        <Popconfirm
          title="Disconnect Google Drive?"
          description="Weekly emails will stop being saved there. Files already saved stay."
          okText="Disconnect"
          onConfirm={disconnect}
        >
          <span className="fw-semibold fs-8 text-danger" style={{ cursor: "pointer" }}>
            {busy === "disconnect" ? "…" : "Disconnect"}
          </span>
        </Popconfirm>
      )}
    </div>
  );
}
