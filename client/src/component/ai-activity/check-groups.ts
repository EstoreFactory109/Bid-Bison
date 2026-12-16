import type { AiCheckBuckets, AiDecision } from "./use-ai-summary";

/**
 * The groups of one AI check, shared by the report card's boxes and the details dialog's tabs,
 * so both show the same groups with the same numbers. Each checked keyword is in exactly one
 * group (server utils/ai-check.util.ts partitionCheck), so they add up to "Checked N keywords".
 */

export type GroupKey = Exclude<keyof AiCheckBuckets, "total" | "held_raises" | "held_cuts" | "yours_changed" | "yours_locked">;

export interface CheckGroup {
  key: GroupKey;
  /** Box label on the card. */
  label: string;
  /** Tab label in the dialog. */
  tab: string;
  accent: "success" | "primary" | "warning" | "muted";
  /** The bid_decisions rows listed under it; none = the group is only counted, `about` says why. */
  actions: AiDecision["action"][];
  /** Shown even at 0. */
  always: boolean;
  /** Empty tab (rows) or what the group means (no rows). */
  about: string;
}

export const CHECK_GROUPS: CheckGroup[] = [
  { key: "on_track", label: "Nothing to change, left alone", tab: "Nothing to change", accent: "success", actions: [], always: true,
    about: "The AI looked at these keywords and no change was called for, so it left them alone. This includes keywords with too few clicks or no sales yet, which it does not judge until there is enough data." },
  { key: "raised", label: "Bids raised", tab: "Raised", accent: "primary", actions: ["raise"], always: true,
    about: "The AI did not raise any bids in this check." },
  { key: "lowered", label: "Bids lowered", tab: "Lowered", accent: "primary", actions: ["lower"], always: true,
    about: "The AI did not lower any bids in this check." },
  { key: "held", label: "Held back", tab: "Held back", accent: "warning", actions: ["held"], always: true,
    about: "No change was held back." },
  { key: "watching", label: "Spend, no sale yet", tab: "Spend, no sale yet", accent: "warning", actions: ["watching"], always: false,
    about: "No keyword with spend and no sale was left in this check." },
  { key: "kept", label: "Kept, it's working", tab: "Kept: working", accent: "success", actions: ["kept"], always: true,
    about: "No earlier change had been shown to work yet." },
  { key: "measuring", label: "Measuring last change", tab: "Measuring", accent: "warning", actions: ["measuring"], always: true,
    about: "No change was waiting on results." },
  { key: "yours", label: "Your recent changes", tab: "Your changes", accent: "muted", actions: [], always: false,
    about: "You changed these bids in the last 14 days, or locked the keyword, so the AI left them alone." },
  { key: "holdout", label: "Comparison group", tab: "Comparison group", accent: "muted", actions: [], always: false,
    about: "Left unchanged on purpose, so the AI's changes can be measured against keywords it did not touch." },
  { key: "not_applied", label: "Did not go through", tab: "Did not go through", accent: "muted", actions: ["not_applied"], always: false,
    about: "The AI worked out a change, but Amazon refused it or a limit kept the bid where it was. These are looked at again in the next check. Checks before 16 Dec 2026 only counted them, so their keywords are not listed." },
  { key: "other", label: "Other", tab: "Other", accent: "muted", actions: [], always: false,
    about: "This check ran before every keyword was put in a group, so these were not recorded in one." },
];

/** The groups to show for a check: every group with keywords, plus the ones always shown. */
export const visibleGroups = (b: AiCheckBuckets): CheckGroup[] => CHECK_GROUPS.filter((g) => g.always || b[g.key] > 0);

/** "20 raises, 26 cuts" inside Held back, or "" when the check did not record the split. */
export function heldSplit(b: AiCheckBuckets): string {
  if (b.held_raises == null || b.held_cuts == null || b.held === 0) return "";
  const bits = [
    b.held_raises ? `${b.held_raises.toLocaleString("en-US")} ${b.held_raises === 1 ? "raise" : "raises"}` : "",
    b.held_cuts ? `${b.held_cuts.toLocaleString("en-US")} ${b.held_cuts === 1 ? "cut" : "cuts"}` : "",
  ].filter(Boolean);
  return bits.join(", ");
}
