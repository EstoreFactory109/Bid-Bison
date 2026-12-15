import dayjs from "dayjs";

/**
 * What the Rule Book says about a rule's runs. Pure.
 *
 * A run that changes nothing writes no Action Log row, so a rule could be on for months with an
 * empty log and no sign that it ran (Alfresco, Dec 2026). The list shows the last run's summary
 * (`last_run_summary` from get-rules: checked / changed / not changed, and why it had nothing to
 * check) and the next scheduled run (`next_run_at`, unix seconds).
 */

export interface RunSummary {
  at: number;
  checked: number;
  changed: number;
  failed: number;
  mode?: string;
  note?: string;
}

export interface RuleRunRow {
  rule_status?: string;
  rule_mode?: string;
  last_run_at?: number | string | null;
  previous_execution_time?: number | string | null;
  last_run_summary?: RunSummary | null;
  next_run_at?: number | null;
}

const when = (unixSec: number): string => dayjs(unixSec * 1000).format("MMM DD, YYYY HH:mm");

/** "Dec 11, 2026 12:37: 12 checked, 0 changed" (or "Not run yet"), plus a second line when there is one. */
export function lastRunText(row: RuleRunRow): { line: string; detail?: string } {
  const s = row?.last_run_summary;
  if (s && Number(s.at) > 0) {
    const test = s.mode === "dry_run";
    const parts = [`${s.checked} checked`, test ? `${s.changed} would change` : `${s.changed} changed`];
    if (s.failed) parts.push(`${s.failed} not changed (Amazon refused or failed)`);
    return {
      line: `${when(Number(s.at))}: ${parts.join(", ")}${test ? " (test run)" : ""}`,
      ...(s.note ? { detail: s.note } : {}),
    };
  }
  const ts = Number(row?.last_run_at || row?.previous_execution_time || 0);
  if (ts > 0) return { line: when(ts) };
  return { line: "Not run yet" };
}

/** When the rule runs next, in words. */
export function nextRunText(row: RuleRunRow): string {
  if (row?.rule_mode === "manual") return "Only when you click Run";
  if (row?.rule_status !== "ACTIVE") return "Off";
  const at = Number(row?.next_run_at || 0);
  return at > 0 ? when(at) : "-";
}

/**
 * The Action Log's old / new value columns, named for what the rule changes. No type = an AI
 * strategy (its rows carry none), which changes bids.
 */
export function valueColumnLabels(ruleType: unknown): { old: string; next: string } {
  const t = String(ruleType ?? "").toLowerCase();
  if (t === "bid" || t === "") return { old: "Old Bid", next: "New Bid" };
  if (t === "budget") return { old: "Old Budget", next: "New Budget" };
  return { old: "Old Value", next: "New Value" };
}
