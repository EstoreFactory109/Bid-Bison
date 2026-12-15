/**
 * strategy-name.util.ts — the names AI strategies carry. Pure.
 *
 * A strategy is named "<preset name> · N campaigns". Applying the same preset twice on one
 * marketplace used to give two strategies that read the same (That Mouse, Dec 2026: "Maintain
 * ACoS, Set the Cruise Control · 100 campaigns" and "... · 88 campaigns", both on). A new name is
 * now made unique per marketplace by a number after the preset name ("... Cruise Control 2 · 88
 * campaigns"), compared with punctuation ignored: the presets were re-punctuated from an em dash
 * to a comma ("Reduce ACoS — Tighten the Belt" -> "Reduce ACoS, Tighten the Belt"), so the old and
 * the new spelling are the same name.
 */

/** A name compared with case, dashes, commas, a middle dot and spacing ignored. */
export function strategyNameKey(name: string | null | undefined): string {
  return String(name ?? '').toLowerCase().replace(/[—–,\-·]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** " · N campaigns" (and a bulk apply's " (part i/n)") at the end of a strategy name. */
const COUNT_TAIL = / · \d+ campaigns?(?: \(part \d+\/\d+\))?$/;

/** The name without its " · N campaigns" count: what two strategies are told apart by. */
export function strategyBaseOf(name: string | null | undefined): string {
  return String(name ?? '').replace(COUNT_TAIL, '');
}

/** The name a strategy carries: "<preset name> · N campaigns". */
export function strategyNameFor(presetName: string, campaignCount: number): string {
  return `${presetName} · ${campaignCount} campaign${campaignCount === 1 ? '' : 's'}`;
}

/**
 * `base`, or `base 2`, `base 3` ... : the first one no existing strategy name already uses (its
 * count left out, punctuation ignored). `existing` = the other strategies of the marketplace.
 */
export function uniqueStrategyBase(base: string, existing: ReadonlyArray<string | null | undefined>): string {
  const taken = new Set(existing.map((n) => strategyNameKey(strategyBaseOf(n))));
  if (!taken.has(strategyNameKey(base))) return base;
  for (let k = 2; k < 10_000; k++) {
    const next = `${base} ${k}`;
    if (!taken.has(strategyNameKey(next))) return next;
  }
  return `${base} ${Date.now()}`;
}

/** A unique "<preset name>[ k] · N campaigns" among `existing`. */
export function uniqueStrategyName(presetName: string, campaignCount: number, existing: ReadonlyArray<string | null | undefined>): string {
  return strategyNameFor(uniqueStrategyBase(presetName, existing), campaignCount);
}

/**
 * The new name of a strategy whose campaign list now holds `campaignCount` campaigns, or
 * undefined to keep it: only a name of the "<preset name>[ k] · N campaigns" form is renamed (any
 * N, so a count that went stale is put right; the number k that made it unique is kept), a name
 * the seller chose is kept. Adding campaigns used to leave the count as it was (That Mouse, Nov
 * 2026: "· 1 campaign" over 2).
 */
export function strategyRenameFor(name: unknown, presetName: unknown, campaignCount: number): string | undefined {
  if (typeof name !== 'string' || typeof presetName !== 'string' || !presetName) return undefined;
  const m = /^(.*) · \d+ campaigns?$/.exec(name);
  if (!m) return undefined;
  const base = m[1]!;
  const numbered = base.startsWith(`${presetName} `) && /^\d+$/.test(base.slice(presetName.length + 1));
  if (base !== presetName && !numbered) return undefined;
  const next = strategyNameFor(base, campaignCount);
  return next === name ? undefined : next;
}
