/** When an eStore Factory account's first Amazon fetch is far enough along to open Bid Bison. */
import { describe, expect, it } from 'vitest';
import { firstFetchState } from '../../utils/first-fetch.util.js';

const counts = (over = {}) => ({ inflight: 0, terminal: 0, oldestReportAgeSec: 60, coreData: 0, coreFailed: 0, ...over });

describe('firstFetchState', () => {
  it('is loading while reports are still being fetched, with progress', () => {
    expect(firstFetchState(counts({ inflight: 1879, terminal: 11, coreData: 1 }))).toEqual({ state: 'loading', done: 11, total: 1890 });
  });

  it('is ready once the fetch settled with core data', () => {
    expect(firstFetchState(counts({ terminal: 1890, coreData: 3 })).state).toBe('ready');
  });

  it('is ready after 24 hours with core data even while the nightly reports keep coming', () => {
    expect(firstFetchState(counts({ inflight: 40, terminal: 1850, coreData: 3, oldestReportAgeSec: 25 * 3600 })).state).toBe('ready');
  });

  it('is delayed when the fetch settled (or 24 h passed) and no core report brought data', () => {
    expect(firstFetchState(counts({ terminal: 1890, coreFailed: 3 })).state).toBe('delayed');
    expect(firstFetchState(counts({ inflight: 5, terminal: 10, oldestReportAgeSec: 25 * 3600 })).state).toBe('delayed');
  });

  it('is loading when nothing has been queued yet or the tenant could not be read', () => {
    expect(firstFetchState(counts()).state).toBe('loading');
    expect(firstFetchState(null)).toEqual({ state: 'loading', done: 0, total: 0 });
  });
});
