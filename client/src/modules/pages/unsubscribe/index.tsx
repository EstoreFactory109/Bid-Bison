import React, { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { Button, Result, Spin } from "antd";
import { httpClient, type ApiFailure } from "../../../core/api/httpClient";
import { clearSession, hasAuthToken, withAgencyToken } from "../../../core/auth/tokenStorage";
import { consumeReturnTo, rememberReturnTo } from "../../../core/auth/returnTo";
import { DisplayNotification } from "../../../config";

/**
 * Where an email's Unsubscribe link lands (the API's GET /unsubscribe sends browsers here).
 * Unsubscribing needs the person signed in as the account the email was sent to: signed out,
 * they are asked to sign in first and brought back here afterwards; signed in as another
 * account, nothing changes and they are told to switch.
 */

type Outcome =
  | { kind: "done"; email: string; weekly: boolean; already: boolean }
  | { kind: "other_account" | "error"; message: string };

export default function Unsubscribe() {
  const location = useLocation();
  const navigate = useNavigate();
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const here = `${location.pathname}${location.search}`;

  const signIn = () => {
    rememberReturnTo(here);
    navigate("/sign-in");
  };

  useEffect(() => {
    if (!hasAuthToken()) {
      DisplayNotification("info", "Please log in first", "Log in to your Bid Bison account to unsubscribe.");
      signIn();
      return;
    }
    const params = new URLSearchParams(location.search);
    const list = params.get("list") === "weekly" ? "weekly" : undefined;
    let live = true;
    // An expired session answers 401 and the app sends the person to sign in: come back here then.
    rememberReturnTo(here);
    // The agency's own account (a selected client's token would be another account).
    withAgencyToken(() =>
      httpClient.post<{ data: { email: string; list: string; already: boolean } }>(
        "email-preferences/unsubscribe",
        { token: params.get("token") ?? "", list },
      ),
    ).then((res) => {
      consumeReturnTo();
      if (!live) return;
      if (res.status) {
        const d = res.data?.data;
        setOutcome({ kind: "done", email: d?.email ?? "", weekly: d?.list === "weekly", already: !!d?.already });
        return;
      }
      const fail = res as ApiFailure;
      const body = (fail.body ?? {}) as { code?: string; message?: string };
      setOutcome({
        kind: body.code === "OTHER_ACCOUNT" || body.code === "STAFF_SESSION" ? "other_account" : "error",
        message: body.message || fail.message || "We could not unsubscribe you just now. Please try again.",
      });
    });
    return () => { live = false; };
  }, []);

  const home = <Button onClick={() => navigate("/")}>Go to Bid Bison</Button>;

  return (
    <div style={{ minHeight: "100vh", display: "flex", alignItems: "center", justifyContent: "center", padding: 24, background: "#F1F4F8" }}>
      <div style={{ background: "#fff", borderRadius: 12, maxWidth: 560, width: "100%", boxShadow: "0 4px 24px rgba(0,0,0,.08)" }}>
        {!outcome ? (
          <div className="text-center py-15"><Spin /></div>
        ) : outcome.kind === "done" ? (
          <Result
            status="success"
            title={outcome.weekly
              ? (outcome.already ? "Weekly report already off" : "Weekly report turned off")
              : (outcome.already ? "Already unsubscribed" : "Unsubscribed")}
            subTitle={outcome.weekly
              ? `${outcome.email} will no longer get the weekly performance report. Your other Bid Bison emails are unchanged.`
              : `${outcome.email} will no longer get Bid Bison marketing emails. Account and security emails (such as password resets) are still sent.`}
            extra={home}
          />
        ) : outcome.kind === "other_account" ? (
          <Result
            status="warning"
            title="Signed in with a different account"
            subTitle={outcome.message}
            extra={[
              <Button
                key="switch"
                type="primary"
                onClick={() => {
                  clearSession();
                  signIn();
                }}
              >
                Sign out and sign in again
              </Button>,
              <span key="home">{home}</span>,
            ]}
          />
        ) : (
          <Result status="error" title="Could not unsubscribe" subTitle={outcome.message} extra={home} />
        )}
      </div>
    </div>
  );
}
