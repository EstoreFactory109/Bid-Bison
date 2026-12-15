import React from "react";

/**
 * Sidebar search ("Search pages, tabs, settings..."), like SellerQI's and Refunzo's.
 * Entries come from the menu the person actually sees (so nobody finds a page they cannot open),
 * plus the tabs inside those pages (EXTRA_ENTRIES, only when their page is in the menu) and the
 * account rows under the gear. Matching is SellerQI's: every typed word must match the name or a
 * keyword, small typos allowed on longer words, the name counting more than a keyword.
 */
export type NavEntry = {
  label: string;
  /** In-app path, or a full URL (eStore Factory account pages). */
  path: string;
  /** Where it sits, e.g. "Campaign Management". */
  section?: string;
  keywords: string[];
};

const MAX_RESULTS = 8;

/** Plain text of a menu label (a string, or a <Link> with text and a badge inside). */
export const textOf = (node: React.ReactNode): string => {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (React.isValidElement(node)) {
    const props = node.props as { children?: React.ReactNode };
    return textOf(props.children);
  }
  return "";
};

/** Search words for pages people look for by another name. Keyed by path. */
const KEYWORDS: Record<string, string[]> = {
  "/dashboard": ["home", "overview", "sales", "acos", "tacos", "spend", "kpi", "performance"],
  "/b-mate": ["ai", "assistant", "chat", "ask", "bmate"],
  "/campaign": ["campaigns", "budget", "sponsored products", "sponsored brands", "sponsored display", "create campaign"],
  "/portfolio": ["portfolios", "portfolio budget"],
  "/ad-groups": ["ad group", "adgroups"],
  "/keyword-report": ["keywords", "targeting", "bids", "search terms"],
  "/product-ads-list": ["product ads", "asin", "sku"],
  "/product-list": ["products", "asin", "sku", "catalog"],
  "/placement": ["placements", "top of search", "product pages", "rest of search"],
  "/automation/ai-strategies": ["ai strategies", "rules", "rule book", "bid rules", "automation", "presets"],
  "/automation/autopilot": ["ai", "autopilot", "auto pilot", "monthly budget", "goal"],
  "/automation/day-parting": ["dayparting", "schedule", "hours", "time of day"],
  "/recommendation-alerts": ["recommendations", "alerts", "buy box", "out of stock", "suggestions"],
  "/keyword-management/keyword-harvesting": ["harvest", "search terms", "negative keywords", "negatives", "keyword research"],
  "/keyword-management/keyword": ["keywords", "keyword research", "ideas"],
  "/advertisement-report": ["reports", "download", "export", "pdf", "excel"],
  "/history": ["change log", "changes", "undo", "activity", "audit"],
  "/profit": ["profit", "margin", "cogs", "net profit"],
  "/book-a-call": ["call", "demo", "meeting", "help", "talk"],
  "/user-accounts": ["clients", "accounts", "switch account"],
  "/manage-user": ["users", "sellers", "customers"],
  "/manage-agencies": ["agencies"],
  "/account-managers": ["staff", "team", "invite"],
  "/user-activity": ["activity", "visits", "logins"],
  "/email-logs": ["emails", "mail"],
  "/ai-health": ["ai", "health", "autopilot accounts"],
  "/my-accounts": ["accounts", "clients"],
};

/** Tabs inside a page, offered only when that page is in the menu (`under`). */
const EXTRA_ENTRIES: (NavEntry & { under: string })[] = [
  { under: "/automation/ai-strategies", label: "Rule Book", path: "/automation/rule-book", section: "Automation", keywords: ["rules", "custom rules", "bid rules", "create rule"] },
  { under: "/automation/ai-strategies", label: "Stock Rules", path: "/automation/stock-rules", section: "Automation", keywords: ["inventory", "stock", "out of stock", "pause ads"] },
  { under: "/keyword-management/keyword-harvesting", label: "Keyword Targeting", path: "/keyword-management/keyword-harvesting/keyword-targeting", section: "Keyword Harvesting", keywords: ["harvest", "add keywords"] },
  { under: "/keyword-management/keyword-harvesting", label: "Negative Keyword Targeting", path: "/keyword-management/keyword-harvesting/negative-keyword-targeting", section: "Keyword Harvesting", keywords: ["negatives", "block", "wasted spend"] },
  { under: "/keyword-management/keyword-harvesting", label: "Manage Negatives", path: "/keyword-management/keyword-harvesting/manage-negatives", section: "Keyword Harvesting", keywords: ["negatives", "negative keywords", "remove negative"] },
];

type MenuItem = { key?: string; label?: React.ReactNode; children?: MenuItem[] } | null | undefined;

/** Every page in the menu the person sees, plus its tabs and the gear's account rows. */
export const buildNavEntries = (menu: MenuItem[], account: NavEntry[] = []): NavEntry[] => {
  const out: NavEntry[] = [];
  const seen = new Set<string>();
  const add = (e: NavEntry) => {
    if (!e.label || !e.path || seen.has(e.path)) return;
    seen.add(e.path);
    out.push(e);
  };
  const walk = (items: MenuItem[], section?: string) => {
    for (const item of items || []) {
      if (!item) continue;
      const label = textOf(item.label).trim();
      if (item.children?.length) {
        walk(item.children, label || section);
      } else if (item.key) {
        add({ label, path: item.key, section, keywords: KEYWORDS[item.key] || [] });
      }
    }
  };
  walk(menu);
  for (const { under, ...entry } of EXTRA_ENTRIES) if (seen.has(under)) add(entry);
  for (const entry of account) add(entry);
  return out;
};

const levenshtein = (a: string, b: string): number => {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const dp = new Array<number>(n + 1);
  for (let j = 0; j <= n; j++) dp[j] = j;
  for (let i = 1; i <= m; i++) {
    let prev = dp[0];
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const temp = dp[j];
      dp[j] = a[i - 1] === b[j - 1] ? prev : 1 + Math.min(prev, dp[j], dp[j - 1]);
      prev = temp;
    }
  }
  return dp[n];
};

// Short words (3 letters or fewer, e.g. "ppc", "ai") must match exactly: typos on them only add noise.
const maxEditDistance = (len: number) => (len <= 3 ? 0 : len <= 5 ? 1 : len <= 8 ? 2 : 3);

/** 0 = found as typed, 1.. = found with that many typos, -1 = not found. */
const wordScoreInText = (word: string, text: string): number => {
  if (text.includes(word)) return 0;
  const maxDist = maxEditDistance(word.length);
  if (maxDist === 0) return -1;
  let best = Infinity;
  for (let start = 0; start < text.length; start++) {
    for (let len = Math.max(1, word.length - maxDist); len <= word.length + maxDist; len++) {
      if (start + len > text.length) break;
      const dist = levenshtein(word, text.slice(start, start + len));
      if (dist < best) best = dist;
    }
  }
  return best <= maxDist ? best : -1;
};

const bestScore = (word: string, texts: string[]) => {
  let best = -1;
  for (const text of texts) {
    const sc = wordScoreInText(word, text);
    if (sc !== -1 && (best === -1 || sc < best)) best = sc;
  }
  return best;
};

/** null = no match; lower is better. */
const entryScore = (entry: NavEntry, words: string[]): number | null => {
  const label = entry.label.toLowerCase();
  const keywords = [...entry.keywords, entry.section || ""].filter(Boolean).map((k) => k.toLowerCase());
  let total = 0;
  for (const word of words) {
    const labelScore = wordScoreInText(word, label);
    const keywordScore = bestScore(word, keywords);
    if (labelScore === -1 && keywordScore === -1) return null;
    total +=
      labelScore === -1
        ? keywordScore + 0.5
        : keywordScore === -1
        ? labelScore
        : Math.min(labelScore, keywordScore + 0.5);
  }
  const phrase = words.join(" ");
  if (words.length > 1 && (label.includes(phrase) || keywords.some((k) => k.includes(phrase)))) total -= 1;
  return total;
};

export const findNavMatches = (entries: NavEntry[], query: string): NavEntry[] => {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  return entries
    .map((entry, index) => ({ entry, index, score: entryScore(entry, words) }))
    .filter((m): m is { entry: NavEntry; index: number; score: number } => m.score !== null)
    .sort((x, y) => x.score - y.score || x.index - y.index)
    .slice(0, MAX_RESULTS)
    .map((m) => m.entry);
};
