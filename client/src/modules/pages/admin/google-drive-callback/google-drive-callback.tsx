import React, { useEffect, useRef, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";

/**
 * Google sends the admin back here after "Connect Google Drive" (redirect URI
 * <app origin>/google-drive-callback). Posts the code to the backend once, then returns to
 * Manage Users.
 */
export default function GoogleDriveCallback() {
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const sent = useRef(false);
  const [text, setText] = useState("Connecting Google Drive…");

  useEffect(() => {
    // A Google code works once: never post it twice (React StrictMode runs effects twice).
    if (sent.current) return;
    sent.current = true;

    const back = () => navigate("/manage-user", { replace: true });
    const error = params.get("error");
    const code = params.get("code");
    const state = params.get("state");

    if (error || !code || !state) {
      DisplayNotification(
        "error",
        "Google Drive not connected",
        error === "access_denied" ? "The Google sign-in was cancelled." : `Google did not finish the sign-in${error ? `: ${error}` : "."}`
      );
      back();
      return;
    }

    (async () => {
      const response = await MakeApiCall("admin/google-drive/callback", "post", { code, state }, true);
      const data = ((response?.data as any)?.data ?? response?.data) as { account_email: string | null; folder_url: string } | undefined;
      if (response?.status && data) {
        DisplayNotification(
          "success",
          "Google Drive connected",
          `Weekly emails will be saved to the "Bid Bison weekly emails" folder${data.account_email ? ` of ${data.account_email}` : ""}.`
        );
      } else {
        setText("Could not connect Google Drive.");
        DisplayNotification("error", "Google Drive not connected", response?.message || "Could not connect Google Drive");
      }
      back();
    })();
  }, [navigate, params]);

  return (
    <div className="d-flex justify-content-center align-items-center" style={{ minHeight: 240 }}>
      <span className="fs-6 text-gray-700">{text}</span>
    </div>
  );
}
