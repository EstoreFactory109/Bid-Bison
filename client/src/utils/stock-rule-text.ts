/**
 * What really happens when two stock rules cover the same products, for the "Same products as
 * another rule" tag on the Stock Rules page and the Autopilot "Stock rules" tab.
 *
 * Every switched-on stock rule runs on its own each day (backend rule-evaluation.worker.ts,
 * executeInventoryGuardRule). A product is paused by whichever rule's pause level it falls under
 * first. Ads come back on only when no running rule still wants them off: a rule whose re-enable
 * level is reached hands its pause to the other rule (`pauseHeir`), which re-enables at its own
 * level. So the stricter rule wins.
 */
export function sameProductsText(others: Array<{ name: string; rule_status: string }>): string {
  const names = others.map((o) => `"${o.name}"${o.rule_status === "ACTIVE" ? "" : " (off, does not run)"}`).join(", ");
  return (
    `Same products as: ${names}. Every rule that is on runs by itself each day. ` +
    "A product is paused when it falls under either rule's pause level, and its ads come back on " +
    "only once it is above the re-enable level of every rule that wants it off, so the stricter rule wins. " +
    "Keep one rule to make this simpler."
  );
}
