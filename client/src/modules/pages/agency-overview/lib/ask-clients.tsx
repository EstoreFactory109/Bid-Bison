/**
 * "Ask about your clients": one question about every client of the agency, answered by the server
 * from the same figures as the table below (read only, nothing is changed). The answer is text;
 * for anything deeper the agency opens that client's account.
 */
import { Alert, Button, Input, Spin } from "antd";
import React, { useRef, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { withAgencyToken } from "../../../../core/auth/tokenStorage";

const SUGGESTIONS = [
  "Which clients need my attention first?",
  "Which client has the highest ACoS?",
  "Whose ad spend dropped the most?",
  "Which clients have stale or missing reports?",
];
const MAX_CHARS = 500;
/** The server answers { pending: true } while it is still reading every client. */
const POLL_MS = 5000;
const MAX_POLLS = 60;

export default function AskClients({ days }: { days: number }) {
  const [question, setQuestion] = useState("");
  const [asked, setAsked] = useState("");
  const [answer, setAnswer] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const ask = async (text: string) => {
    const q = text.trim();
    if (!q || busy) return;
    const mine = ++seq.current;
    setBusy(true); setError(null); setAnswer(null); setAsked(q);
    for (let i = 0; i < MAX_POLLS; i++) {
      const res = await withAgencyToken(() => httpClient.post<any>("agency/ask", { question: q, days }, true));
      if (mine !== seq.current) return;
      const body = res.status ? res.data?.data : null;
      if (body?.pending) { await new Promise((r) => setTimeout(r, POLL_MS)); if (mine !== seq.current) return; continue; }
      if (body?.answer) setAnswer(String(body.answer));
      else setError(res.status ? "No answer came back. Please try again." : (("message" in res && res.message) || "The question could not be answered. Please try again."));
      setBusy(false);
      return;
    }
    setError("Reading every client is taking longer than usual. Please ask again in a minute.");
    setBusy(false);
  };

  return (
    <div className="card p-4 mb-5" style={{ background: "var(--color-surface)" }}>
      <div className="fw-bold mb-2">Ask about your clients</div>
      <div className="d-flex gap-2">
        <Input
          size="large" value={question} maxLength={MAX_CHARS} disabled={busy}
          placeholder="For example: which client's ACoS got worse this month?"
          onChange={(e) => setQuestion(e.target.value)}
          onPressEnter={() => void ask(question)}
        />
        <Button size="large" type="primary" loading={busy} disabled={!question.trim()} onClick={() => void ask(question)}>Ask</Button>
      </div>
      <div className="d-flex flex-wrap gap-2 mt-3">
        {SUGGESTIONS.map((s) => (
          <Button key={s} size="small" disabled={busy} onClick={() => { setQuestion(s); void ask(s); }}>{s}</Button>
        ))}
      </div>
      {busy && <div className="mt-3 text-muted"><Spin size="small" /> Reading your clients' figures. The first question can take a few minutes for many clients.</div>}
      {error && <Alert className="mt-3" type="error" showIcon message={error} />}
      {answer && (
        <div className="mt-3">
          <div className="text-muted" style={{ fontSize: 12 }}>You asked: {asked}</div>
          <div style={{ whiteSpace: "pre-wrap" }}>{answer}</div>
          <div className="text-muted mt-2" style={{ fontSize: 12 }}>Answered from the figures below (last {days} days against the {days} before). To go deeper, open that client in Manage Clients.</div>
        </div>
      )}
    </div>
  );
}
