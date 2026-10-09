/**
 * Tests for core/attribution/attributionWindow — the app-wide Sponsored Products
 * attribution window (7-day / 14-day) — and the two places that consume it without a
 * page having to: the request interceptor (adds `attribution=`) and the response cache
 * (keys are scoped per window, so a toggle never serves the other window's figures).
 */

import { beforeEach, describe, expect, it } from 'vitest';
import axios from 'axios';

let sent: Array<Record<string, unknown>> = [];
axios.defaults.adapter = async (config) => {
  sent.push(config as unknown as Record<string, unknown>);
  return { data: {}, status: 200, statusText: 'OK', headers: {}, config } as never;
};

const {
  ATTRIBUTION_STORAGE_KEY,
  getAttributionWindow,
  normalizeAttributionWindow,
  setAttributionWindow,
  shouldSendAttribution,
  subscribeAttributionWindow,
  urlHasAttributionParam,
} = await import('../../core/attribution/attributionWindow');
const { httpClient } = await import('../../core/api/httpClient');
const { getCached, setCached, clearCacheByPrefix } = await import('../../utils/api-cache');

beforeEach(() => {
  sent = [];
  setAttributionWindow('7d');
  clearCacheByPrefix('');
});

describe('the selection', () => {
  it('defaults to 7-day', () => {
    expect(getAttributionWindow()).toBe('7d');
  });

  it('only accepts 7d / 14d; anything else is 7d', () => {
    expect(normalizeAttributionWindow('14d')).toBe('14d');
    expect(normalizeAttributionWindow('7d')).toBe('7d');
    for (const bad of ['30d', '', null, undefined, 14]) {
      expect(normalizeAttributionWindow(bad)).toBe('7d');
    }
  });

  it('persists the choice and notifies subscribers', () => {
    let calls = 0;
    const off = subscribeAttributionWindow(() => calls++);
    setAttributionWindow('14d');
    expect(getAttributionWindow()).toBe('14d');
    expect(localStorage.getItem(ATTRIBUTION_STORAGE_KEY)).toBe('14d');
    expect(calls).toBe(1);
    setAttributionWindow('14d'); // no change, no notification
    expect(calls).toBe(1);
    off();
  });
});

describe('which requests carry the window', () => {
  it('report and dashboard reads do', () => {
    for (const url of [
      'advertising/dashboard/cards?marketplace_id=X',
      'advertising/get-all-campaigns-list?x=1',
      'advertising/ad-group-list',
      'advertising/product-analytics/ads',
      'targeting/keyword-list?page=1',
      'targeting/product-audience-list',
      'advertising/campaign-placements',
      'http://localhost:3000/api/v1/advertising/portfolio-campaigns',
      '/advertising/get-all-portfolios',
    ]) {
      expect(shouldSendAttribution(url), url).toBe(true);
    }
  });

  it('AI, rules, harvesting and writes do not', () => {
    for (const url of [
      'ai/recommendations',
      'rule-management/list',
      'advertising/keyword-targeting/search-term',
      'advertising/update-campaign',
      'advertising/campaigns/list-something-else',
      'user/profile',
      undefined,
    ]) {
      expect(shouldSendAttribution(url), String(url)).toBe(false);
    }
  });

  it('detects an explicit attribution parameter', () => {
    expect(urlHasAttributionParam('targeting/keyword-list?a=1&attribution=14d')).toBe(true);
    expect(urlHasAttributionParam('targeting/keyword-list?a=1')).toBe(false);
  });
});

describe('request interceptor', () => {
  it('appends the current window to report requests', async () => {
    setAttributionWindow('14d');
    await httpClient.get('targeting/keyword-list?page=1');
    expect(sent[0].params).toEqual({ attribution: '14d' });
  });

  it('sends 7d by default', async () => {
    await httpClient.get('advertising/dashboard/cards', { marketplace_id: 'X' });
    expect(sent[0].params).toEqual({ marketplace_id: 'X', attribution: '7d' });
  });

  it('leaves other endpoints alone', async () => {
    setAttributionWindow('14d');
    await httpClient.get('ai/recommendations');
    expect(sent[0].params).toBeUndefined();
  });
});

describe('response cache', () => {
  it('keeps the two windows apart under one caller key', () => {
    setCached('keyword-list:{}', 'seven');
    setAttributionWindow('14d');
    expect(getCached('keyword-list:{}')).toBeNull();
    setCached('keyword-list:{}', 'fourteen');
    setAttributionWindow('7d');
    expect(getCached('keyword-list:{}')).toBe('seven');
  });
});
