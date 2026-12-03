/**
 * Whether the dashboard's Total Sales (and so TACoS and organic sales) can be trusted for a
 * period, when the orders report gave no order for it.
 *
 * Total Sales is the sum of the orders report. When Amazon refuses that report (Simply Clean
 * AU: every SP-API report answered 403 for five weeks) or it fails on every run, the table is
 * empty and the card read $0 / A$0, as if the account had sold nothing. A zero that means "no
 * data" must say so. A period with no orders on an account whose report arrives fine is a real
 * zero and stays one.
 */
export interface StoreSalesStatus {
  available: boolean;
  /** Why it is not available, in words for the seller. */
  reason?: string;
}

export function storeSalesStatus(opts: {
  /** Order lines the report holds for the period. */
  rowsInPeriod: number;
  /** Amazon refuses the orders report for the current connection. */
  accessDenied: boolean;
  /** Orders report runs of the last days that failed / finished. */
  failedRecent: number;
  doneRecent: number;
}): StoreSalesStatus {
  if (opts.rowsInPeriod > 0) return { available: true };
  if (opts.accessDenied) {
    return {
      available: false,
      reason: 'Amazon refuses this account\'s orders report (access denied), so Total Sales, TACoS and organic sales cannot be worked out. Reconnect Amazon Selling Partner in Settings.',
    };
  }
  if (opts.failedRecent > 0 && opts.doneRecent === 0) {
    return {
      available: false,
      reason: 'The orders report has failed on every recent run, so Total Sales and TACoS cannot be worked out yet.',
    };
  }
  return { available: true };
}
