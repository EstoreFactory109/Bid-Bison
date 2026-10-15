import { useEffect, useState } from "react";
import { httpClient } from "../../core/api/httpClient";

/**
 * What the AI has done across the whole account, for the moments a seller is deciding whether
 * to keep paying: the trial banner, the locked screen and the cancel dialog.
 *
 * Reads GET ai-activity/retention, which works for a locked or cancelling account. `has_ai` is
 * false until a real check has run, and every caller then shows nothing about the AI — never a
 * zero, and never a promise. Every line below states a count the server read from the account.
 */

export interface AiRetention {
  has_ai: boolean;
  currency: string;
  keywords_managed: number;
  checks: number;
  decisions: number;
  saved: { amount: number; terms: number };
  found: { count: number; sales_since: number };
  success: { worked: number; total: number; rate: number | null };
  since: number | null;
}

/** Loads the retention numbers once when `enabled`. Null while loading, on error, or when there is no AI. */
export function useAiRetention(enabled = true): AiRetention | null {
  const [data, setData] = useState<AiRetention | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("ai-activity/retention", undefined, true);
      const d: AiRetention | null = res.status ? ((res.data as any)?.data ?? null) : null;
      if (live) setData(d?.has_ai ? d : null);
    })();
    return () => { live = false; };
  }, [enabled]);
  return data;
}

const n = (v: number) => v.toLocaleString("en-US");

/** The true, plain-words lines: only the facts that are non-zero. */
export function retentionLines(r: AiRetention): string[] {
  const lines: string[] = [
    `${n(r.checks)} AI ${r.checks === 1 ? "check" : "checks"} of your account, one every 48 hours`,
  ];
  if (r.keywords_managed > 0) lines.push(`${n(r.keywords_managed)} keywords being watched`);
  if (r.saved.amount > 0) {
    lines.push(`${r.currency}${n(Math.round(r.saved.amount))} of wasted spend stopped (${r.saved.terms} search ${r.saved.terms === 1 ? "term" : "terms"} blocked)`);
  }
  if (r.found.count > 0) lines.push(`${r.found.count} new profitable ${r.found.count === 1 ? "keyword" : "keywords"} found and added`);
  if (r.success.rate != null) lines.push(`${r.success.rate}% of its bid changes have worked so far`);
  return lines;
}

export function AiRetentionPanel({ data, heading, tone = "success" }: { data: AiRetention; heading: string; tone?: "success" | "light" }) {
  return (
    <div className={`rounded px-4 py-3 text-start ${tone === "success" ? "bg-light-success" : "bg-light"}`}>
      <div className="fw-bold fs-6 text-gray-900 mb-2">{heading}</div>
      {retentionLines(data).map((l) => (
        <div key={l} className="fs-7 text-gray-800 mb-1">✅ {l}</div>
      ))}
    </div>
  );
}
