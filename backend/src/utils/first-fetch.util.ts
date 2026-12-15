/**
 * Has an eStore Factory account's first Amazon fetch brought enough data to open Bid Bison without empty pages?
 * The same rule as the "first analysis ready" email (services/first-analysis-email.service.ts): ready once a core
 * report has data and the first fetch has settled, or 24 h after the first report was queued. Pure.
 */
export type FetchCounts = {
  inflight: number;
  terminal: number;
  oldestReportAgeSec: number | null;
  coreData: number;
  coreFailed: number;
};

export type FirstFetchState = 'loading' | 'ready' | 'delayed';
export type FirstFetch = { state: FirstFetchState; done: number; total: number };

export const FIRST_FETCH_MAX_WAIT_SECONDS = 24 * 60 * 60;

export function firstFetchState(c: FetchCounts | null): FirstFetch {
  if (!c) return { state: 'loading', done: 0, total: 0 };
  const done = c.terminal;
  const total = c.terminal + c.inflight;
  const settled = c.inflight === 0 && c.terminal > 0;
  const waited = c.oldestReportAgeSec != null && c.oldestReportAgeSec > FIRST_FETCH_MAX_WAIT_SECONDS;
  if (!settled && !waited) return { state: 'loading', done, total };
  if (c.coreData > 0) return { state: 'ready', done, total };
  return { state: 'delayed', done, total };
}
