/**
 * How the AI Strategies list names each strategy. Pure.
 *
 * - "<preset> · N campaigns" carries a count that went stale when campaigns were added (That
 *   Mouse: "· 1 campaign" over 2): the title shows the count of the real campaign list.
 * - Strategies made before the presets were re-punctuated carry the old spelling ("Reduce ACoS -
 *   Tighten the Belt" beside "Reduce ACoS, Tighten the Belt"): shown with the preset's current name.
 * - Two strategies that still read the same (made before names were kept unique, e.g. "Maintain
 *   ACoS, Set the Cruise Control · 100 campaigns" and "... · 88 campaigns") get their id: "(#9)".
 *   Nothing stored is renamed.
 */

const COUNT_TAIL = /\s·\s\d+ campaigns?$/;

/** A name with case, dashes, commas and spacing ignored (as the server compares them). */
export function nameKey(name: unknown): string {
  return String(name ?? "").toLowerCase().replace(/[—–,\-·]/g, " ").replace(/\s+/g, " ").trim();
}

/** The name with its count set to the real number of campaigns. */
export function strategyTitle(name: unknown, count: number): string {
  const n = String(name ?? "");
  return COUNT_TAIL.test(n) && count > 0
    ? n.replace(COUNT_TAIL, ` · ${count} campaign${count === 1 ? "" : "s"}`)
    : n;
}

/** The old spelling of the preset name at the start of `title` replaced by the current one. */
function withCurrentPresetName(title: string, presetName: unknown, currentName: string | undefined): string {
  if (!currentName || typeof presetName !== "string" || !presetName) return title;
  if (!title.startsWith(presetName) || presetName === currentName) return title;
  if (nameKey(presetName) !== nameKey(currentName)) return title;
  return currentName + title.slice(presetName.length);
}

export interface NamedStrategy {
  id?: unknown;
  name?: unknown;
  preset_key?: unknown;
  preset_name?: unknown;
  campaign_list?: unknown;
}

function campaignCount(cl: unknown): number {
  try {
    const obj = typeof cl === "string" ? JSON.parse(cl) : cl;
    return obj && typeof obj === "object" ? Object.keys(obj).length : 0;
  } catch {
    return 0;
  }
}

/**
 * Each strategy with `name` set to what the list shows. `presets` = the catalog ({key, name}),
 * for the preset's current spelling.
 */
export function withDisplayNames<T extends NamedStrategy>(rows: T[], presets: Array<{ key?: unknown; name?: unknown }>): T[] {
  const current = new Map<string, string>();
  for (const p of presets ?? []) if (p?.key && typeof p.name === "string") current.set(String(p.key), p.name);

  const titles = (rows ?? []).map((r) =>
    withCurrentPresetName(strategyTitle(r?.name, campaignCount(r?.campaign_list)), r?.preset_name, current.get(String(r?.preset_key ?? ""))),
  );
  const seen = new Map<string, number>();
  const keys = titles.map((t) => nameKey(t.replace(COUNT_TAIL, "")));
  for (const k of keys) seen.set(k, (seen.get(k) ?? 0) + 1);

  return (rows ?? []).map((r, i) => {
    const twin = (seen.get(keys[i]!) ?? 0) > 1 && r?.id != null;
    return { ...r, name: twin ? `${titles[i]} (#${r.id})` : titles[i] };
  });
}
