/**
 * Tests for the demo gate.
 *
 * Three properties, and they are the whole reason this sits in the transport layer rather
 * than in each screen:
 *
 *  1. OFF means untouched. Every request goes to the network exactly as before, so a feature
 *     nobody has fixtured is not quietly changed by this existing.
 *  2. ON means nothing reaches the network. Not "paths with fixtures" — everything. A path
 *     with no fixture fails loudly, because a screen showing one real figure beside invented
 *     ones is the single outcome this must never produce.
 *  3. Writes are refused before any fixture is consulted, so a seller who finds the flag can
 *     press every button on a page and change nothing.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  demoIntercept,
  registerDemo,
  demoOk,
  __setDemoScenario,
  DEMO_WRITE_MESSAGE,
} from '../../core/demo/demo-mode';

registerDemo('test-feature', [
  {
    match: /^widgets(\/|$)/,
    methods: ['get'],
    handler: (req) => {
      if (req.scenario === 'new') return demoOk({ rows: [] });
      if (req.path === 'widgets') return demoOk({ rows: [{ id: 1 }], page: req.params?.['page'] ?? 1 });
      if (/^widgets\/\d+$/.test(req.path)) return demoOk({ id: 7 });
      return undefined;
    },
  },
]);

beforeEach(() => __setDemoScenario(null));

describe('off — the property the whole app depends on', () => {
  // This gate sits inside httpClient.request, which every request in the application passes
  // through. If it ever answered while demo mode is off, nothing in the product would work.
  // The 57 existing httpClient and MakeApiCall tests are the other half of this proof: they
  // run with no ?demo and assert that real requests go out, unchanged.
  it('returns undefined so the request goes to the network', () => {
    expect(demoIntercept({ path: 'widgets', method: 'get' })).toBeUndefined();
    expect(demoIntercept({ path: 'anything/at/all', method: 'post' })).toBeUndefined();
  });

  it('stays off for a write, which is the path that could do damage', () => {
    for (const method of ['post', 'put', 'patch', 'delete']) {
      expect(demoIntercept({ path: 'autopilot/settings', method })).toBeUndefined();
    }
  });

  it('stays off for a path that HAS fixtures registered', () => {
    // The registration exists either way; what decides is the scenario, not the route table.
    expect(demoIntercept({ path: 'widgets', method: 'get' })).toBeUndefined();
  });
});

describe('on', () => {
  beforeEach(() => __setDemoScenario('full'));

  it('answers a fixtured path', () => {
    const res = demoIntercept({ path: 'widgets', method: 'get' });
    expect(res).toMatchObject({ status: true, data: { data: { rows: [{ id: 1 }] } } });
  });

  it('passes params through, so a paged screen can page', () => {
    const res = demoIntercept({ path: 'widgets', method: 'get', params: { page: 3 } });
    expect((res as any).data.data.page).toBe(3);
  });

  it('matches a path carrying an id', () => {
    expect(demoIntercept({ path: 'widgets/7', method: 'get' })).toMatchObject({ status: true });
  });

  it('fails loudly on a path with no fixture — never silently', () => {
    // The property that makes this safe to leave un-gated. An un-fixtured screen looks
    // broken, which is correct and visible; the alternative is it quietly showing the truth.
    const res = demoIntercept({ path: 'billing/invoices', method: 'get' });
    expect(res).toBeDefined();
    expect(res!.status).toBe(false);
    expect(res!.message).toMatch(/no sample data/i);
  });

  it('normalises a leading slash and a baked-in query string', () => {
    expect(demoIntercept({ path: '/widgets?page=2', method: 'get' })).toMatchObject({ status: true });
  });

  it('refuses every write, fixture or not', () => {
    for (const method of ['post', 'put', 'patch', 'delete']) {
      const res = demoIntercept({ path: 'widgets', method });
      expect(res).toMatchObject({ status: false, message: DEMO_WRITE_MESSAGE });
    }
  });

  it('refuses a write even on a path a GET fixture would have answered', () => {
    // Checked before any handler runs. A handler that answered a POST with a success would
    // have the page tell the seller something was saved.
    expect(demoIntercept({ path: 'widgets/7', method: 'post' })!.status).toBe(false);
  });

  it('ignores the method a registration did not claim', () => {
    // Registered for GET only; a HEAD falls through to the no-fixture answer rather than
    // being handed to a handler that was not written for it.
    const res = demoIntercept({ path: 'widgets', method: 'head' as never });
    expect(res!.status).toBe(false);
  });
});

describe('scenarios', () => {
  it('hands the scenario to the handler, so one fixture set serves several states', () => {
    __setDemoScenario('new');
    const res = demoIntercept({ path: 'widgets', method: 'get' });
    expect((res as any).data.data.rows).toEqual([]);

    __setDemoScenario('full');
    expect((demoIntercept({ path: 'widgets', method: 'get' }) as any).data.data.rows).toHaveLength(1);
  });
});
