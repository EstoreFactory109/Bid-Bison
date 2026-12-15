import { AsyncLocalStorage } from 'node:async_hooks';
import type { Pool } from 'mysql2/promise';
import { runSummaryOf, tallyLogStatus, type RuleRunTally } from '../utils/rule-run-summary.util.js';
import { logger } from '../utils/logger.js';

/**
 * The run summary of the master rule a worker is evaluating (utils/rule-run-summary.util.ts),
 * shared by the rule-evaluation and keyword-harvesting workers. Entered once per master with
 * `enterWith`, like aiCheckStore, so the executors and the log writers reach it without new
 * parameters. Everything is a no-op outside a master's run.
 */
export const ruleRunStore = new AsyncLocalStorage<RuleRunTally>();

/** `n` more entities were checked against the rule's conditions in this run. */
export function noteChecked(n = 1): void {
  const t = ruleRunStore.getStore();
  if (t) t.checked += n;
}

/** Why a sub-rule had nothing to check, for the run summary. */
export function noteNothingToCheck(text: string): void {
  ruleRunStore.getStore()?.notes.push(text);
}

/** A log row was written with this status. */
export function noteLogged(status: string): void {
  const t = ruleRunStore.getStore();
  if (t) tallyLogStatus(t, status);
}

/**
 * Stores what this run did on the master row (`last_run_summary`), shown on the Rule Book. Its own
 * statement, so a tenant without the column yet loses only this; never throws.
 */
export async function storeRunSummary(pool: Pool, masterId: number, tally: RuleRunTally, mode: string, worker: string): Promise<void> {
  await pool.query(
    `UPDATE master_rule_data SET last_run_summary = ? WHERE id = ?`,
    [JSON.stringify(runSummaryOf(tally, Math.floor(Date.now() / 1000), mode)), masterId],
  ).catch((err) => {
    logger.warn(`${worker}: could not store the run summary for master=${masterId}: ${err instanceof Error ? err.message : String(err)}`);
  });
}
