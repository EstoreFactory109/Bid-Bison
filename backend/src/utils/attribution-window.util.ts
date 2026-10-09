/**
 * The attribution window Sponsored Products sales / orders / units are REPORTED on.
 *
 * Amazon gives every SP report row two windows — sales7d/purchases7d/units_sold_clicks7d
 * and the same names with 14d — and both are stored. The Ads console shows sellers the
 * 7-day figures and vendors the 14-day ones, so the seller chooses (client toggle
 * "Attribution: 7-day | 14-day"); the default is 7-day, the seller view, which a QA pass
 * against the console confirmed (see the ATTRIBUTION note in advertising-filter.util).
 * Sponsored Brands has only a 14-day figure and Sponsored Display one `sales` column;
 * neither changes with the window.
 *
 * HOW THE CHOICE REACHES THE SQL. `attributionWindowMiddleware` parses `attribution`
 * once per request and runs the rest of the request inside `runWithAttributionWindow`
 * (an AsyncLocalStorage scope). Repository code asks `spCols()` for the column names
 * and gets the request's window — so the dashboard, every report table and the exports
 * that share those repository functions follow the toggle without the value being passed
 * through ~25 repository and service signatures.
 *
 * Anything that runs outside a request — rule evaluation, keyword harvesting, the weekly
 * report/email, AI and autopilot workers — has no scope and reads the default (7-day),
 * exactly as before the toggle existed. The client only sends the parameter on report
 * endpoints, so the AI / autopilot HTTP routes stay on the default too.
 *
 * SAFETY. Column names are only ever taken from the frozen whitelist below, indexed by a
 * value that `parseAttributionWindow` has already narrowed to '7d' | '14d'. Raw user
 * input never reaches a SQL string.
 */

import { AsyncLocalStorage } from 'node:async_hooks';

export type AttributionWindow = '7d' | '14d';

export const ATTRIBUTION_WINDOWS: readonly AttributionWindow[] = Object.freeze(['7d', '14d']);

/** The Amazon Ads console's window for sellers. */
export const DEFAULT_ATTRIBUTION_WINDOW: AttributionWindow = '7d';

/** Query / body parameter name the client sends. */
export const ATTRIBUTION_PARAM = 'attribution';

/** Header alternative, for callers that cannot add a query parameter. */
export const ATTRIBUTION_HEADER = 'x-attribution-window';

export interface SpAttributionColumns {
  /** Attributed sales. */
  readonly sales: 'sales7d' | 'sales14d';
  /** Attributed orders (Amazon's `purchases*`). */
  readonly orders: 'purchases7d' | 'purchases14d';
  /** Attributed units. */
  readonly units: 'units_sold_clicks7d' | 'units_sold_clicks14d';
}

const SP_COLUMNS: Readonly<Record<AttributionWindow, SpAttributionColumns>> = Object.freeze({
  '7d': Object.freeze({ sales: 'sales7d', orders: 'purchases7d', units: 'units_sold_clicks7d' }),
  '14d': Object.freeze({ sales: 'sales14d', orders: 'purchases14d', units: 'units_sold_clicks14d' }),
});

/**
 * Narrow anything a request can carry to a window. Only '7d' and '14d' (any case, outer
 * whitespace ignored) are accepted; everything else — missing, '30d', '14', an array,
 * an object — is the default. Never throws: a bad value must not break a report.
 */
export function parseAttributionWindow(raw: unknown): AttributionWindow {
  const value = Array.isArray(raw) ? raw[0] : raw;
  if (typeof value !== 'string') return DEFAULT_ATTRIBUTION_WINDOW;
  const normalized = value.trim().toLowerCase();
  return normalized === '14d' ? '14d' : DEFAULT_ATTRIBUTION_WINDOW;
}

const storage = new AsyncLocalStorage<AttributionWindow>();

/** The window of the request being served, or the default outside a request. */
export function currentAttributionWindow(): AttributionWindow {
  return storage.getStore() ?? DEFAULT_ATTRIBUTION_WINDOW;
}

/** Run `fn` (and everything it awaits) with `window` as the current window. */
export function runWithAttributionWindow<T>(window: AttributionWindow, fn: () => T): T {
  return storage.run(parseAttributionWindow(window), fn);
}

/** Sponsored Products column names for a window (the current request's by default). */
export function spCols(window: AttributionWindow = currentAttributionWindow()): SpAttributionColumns {
  return SP_COLUMNS[parseAttributionWindow(window)];
}

/**
 * Attributed sales of one all_targeting_list / all_search_term_list row.
 *
 * Those snapshot tables mix ad types. SP rows carry both windows; SB/SD rows have a
 * single figure, which targeting-sync stores in the 14-day column. So the 14-day window
 * reads `sales14d` for every row, while the 7-day window must still read SB/SD from
 * `sales14d` (their only figure) and SP from `sales7d`.
 */
export function snapshotSalesExpr(window: AttributionWindow = currentAttributionWindow()): string {
  return parseAttributionWindow(window) === '14d'
    ? 'sales14d'
    : `(CASE WHEN campaign_type = 'SPONSORED_PRODUCTS' THEN sales7d ELSE sales14d END)`;
}

/** Orders counterpart of `snapshotSalesExpr`. */
export function snapshotOrdersExpr(window: AttributionWindow = currentAttributionWindow()): string {
  return parseAttributionWindow(window) === '14d'
    ? 'purchases14d'
    : `(CASE WHEN campaign_type = 'SPONSORED_PRODUCTS' THEN purchases7d ELSE purchases14d END)`;
}
