/**
 * The Sponsored Products attribution-window helper and the middleware that scopes it.
 *
 * Every user-facing SP figure (dashboard, report tables, their HAVING filters) gets its
 * column names from spCols() / snapshotSalesExpr(), so these are the guarantees the toggle
 * rests on: only '7d' / '14d' ever map to a column, anything else is 7-day, and the choice
 * made for one request is visible to everything that request awaits — and to nothing else.
 */
import { describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import {
  currentAttributionWindow,
  DEFAULT_ATTRIBUTION_WINDOW,
  parseAttributionWindow,
  runWithAttributionWindow,
  snapshotOrdersExpr,
  snapshotSalesExpr,
  spCols,
} from '../../utils/attribution-window.util.js';
import { attributionWindowMiddleware } from '../../middleware/attribution-window.middleware.js';
import { buildHavingClause, havingExpression } from '../../utils/advertising-filter.util.js';

describe('parseAttributionWindow', () => {
  it('defaults to 7-day, the Amazon Ads console window for sellers', () => {
    expect(DEFAULT_ATTRIBUTION_WINDOW).toBe('7d');
    expect(parseAttributionWindow(undefined)).toBe('7d');
    expect(parseAttributionWindow(null)).toBe('7d');
    expect(parseAttributionWindow('')).toBe('7d');
  });

  it('accepts the two windows, ignoring case and outer whitespace', () => {
    expect(parseAttributionWindow('7d')).toBe('7d');
    expect(parseAttributionWindow('14d')).toBe('14d');
    expect(parseAttributionWindow(' 14D ')).toBe('14d');
  });

  it('falls back to 7-day for anything else, never throwing', () => {
    for (const bad of ['30d', '14', '1d', '14d; DROP TABLE x', 14, {}, true]) {
      expect(parseAttributionWindow(bad)).toBe('7d');
    }
  });

  it('reads the first value when a query string repeats the parameter', () => {
    expect(parseAttributionWindow(['14d', '7d'])).toBe('14d');
    expect(parseAttributionWindow(['bogus', '14d'])).toBe('7d');
  });
});

describe('spCols', () => {
  it('maps 7d to the 7-day SP columns', () => {
    expect(spCols('7d')).toEqual({ sales: 'sales7d', orders: 'purchases7d', units: 'units_sold_clicks7d' });
  });

  it('maps 14d to the 14-day SP columns', () => {
    expect(spCols('14d')).toEqual({ sales: 'sales14d', orders: 'purchases14d', units: 'units_sold_clicks14d' });
  });

  it('only ever returns whitelisted column names, even for junk', () => {
    expect(spCols('sales7d) OR 1=1 --' as never)).toEqual(spCols('7d'));
  });

  it('is frozen, so no caller can repoint a column for everyone', () => {
    expect(Object.isFrozen(spCols('7d'))).toBe(true);
    expect(Object.isFrozen(spCols('14d'))).toBe(true);
  });

  it('reads the current request window when none is passed', () => {
    expect(spCols().sales).toBe('sales7d');
    runWithAttributionWindow('14d', () => expect(spCols().sales).toBe('sales14d'));
  });
});

describe('snapshot expressions (all_targeting_list / all_search_term_list)', () => {
  it('7d reads SP rows from the 7-day column and SB/SD from their only (14d) column', () => {
    expect(snapshotSalesExpr('7d')).toBe(
      `(CASE WHEN campaign_type = 'SPONSORED_PRODUCTS' THEN sales7d ELSE sales14d END)`,
    );
    expect(snapshotOrdersExpr('7d')).toBe(
      `(CASE WHEN campaign_type = 'SPONSORED_PRODUCTS' THEN purchases7d ELSE purchases14d END)`,
    );
  });

  it('14d reads every row from the 14-day column — SB/SD are stored there either way', () => {
    expect(snapshotSalesExpr('14d')).toBe('sales14d');
    expect(snapshotOrdersExpr('14d')).toBe('purchases14d');
  });
});

describe('request scope', () => {
  it('is the default outside any request — workers, rules, weekly email', () => {
    expect(currentAttributionWindow()).toBe('7d');
  });

  it('survives awaits inside the scope and does not leak out of it', async () => {
    const seen = await runWithAttributionWindow('14d', async () => {
      await new Promise((r) => setTimeout(r, 1));
      await Promise.resolve();
      return currentAttributionWindow();
    });
    expect(seen).toBe('14d');
    expect(currentAttributionWindow()).toBe('7d');
  });

  it('keeps concurrent scopes apart', async () => {
    const run = (w: '7d' | '14d', ms: number) =>
      runWithAttributionWindow(w, async () => {
        await new Promise((r) => setTimeout(r, ms));
        return currentAttributionWindow();
      });
    await expect(Promise.all([run('14d', 5), run('7d', 1), run('14d', 2)])).resolves.toEqual(['14d', '7d', '14d']);
  });
});

describe('attributionWindowMiddleware (through a real Express app)', () => {
  const app = express();
  app.use(express.json());
  app.use(attributionWindowMiddleware);
  // An async handler that awaits before reading — the shape of every report endpoint.
  app.all('/probe', async (_req, res) => {
    await new Promise((r) => setTimeout(r, 1));
    res.json({ window: currentAttributionWindow(), sales: spCols().sales });
  });

  const call = async (path: string, init?: RequestInit) => {
    const server = app.listen(0);
    try {
      const { port } = server.address() as AddressInfo;
      const res = await fetch(`http://127.0.0.1:${port}${path}`, init);
      return (await res.json()) as { window: string; sales: string };
    } finally {
      server.close();
    }
  };

  it('defaults to 7d', async () => {
    expect(await call('/probe')).toEqual({ window: '7d', sales: 'sales7d' });
  });

  it('uses 14d when the query asks for it', async () => {
    expect(await call('/probe?attribution=14d')).toEqual({ window: '14d', sales: 'sales14d' });
  });

  it('falls back to 7d for an invalid value instead of rejecting', async () => {
    expect(await call('/probe?attribution=28d')).toEqual({ window: '7d', sales: 'sales7d' });
  });

  it('reads a JSON body field (POST report endpoints)', async () => {
    const out = await call('/probe', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ attribution: '14d' }),
    });
    expect(out.window).toBe('14d');
  });

  it('reads the X-Attribution-Window header', async () => {
    expect((await call('/probe', { headers: { 'x-attribution-window': '14d' } })).window).toBe('14d');
  });
});

describe('metric-filter HAVING follows the window for SP only', () => {
  const f = [{ attribute: 'ACoS', operator: '<', value: 30 }] as never;

  it('defaults to the 7-day SP columns', () => {
    expect(buildHavingClause(f, 'sp').clause).toContain('SUM(sales7d)');
  });

  it('uses the 14-day SP columns when asked', () => {
    const { clause } = buildHavingClause(f, 'sp', '14d');
    expect(clause).toContain('SUM(sales14d)');
    expect(clause).not.toContain('sales7d');
  });

  it('maps both wire keys (sales7d / sales14d) onto the selected window', () => {
    for (const key of ['sales7d', 'sales14d', 'sales']) {
      expect(havingExpression(key, 'sp', '7d')).toBe('ROUND(SUM(sales7d),2)');
      expect(havingExpression(key, 'sp', '14d')).toBe('ROUND(SUM(sales14d),2)');
    }
    expect(havingExpression('orders', 'sp', '14d')).toBe('SUM(purchases14d)');
  });

  it('leaves Sponsored Brands / Display on their single sales column in either window', () => {
    for (const w of ['7d', '14d'] as const) {
      expect(havingExpression('sales14d', 'sb_sd', w)).toBe('ROUND(SUM(sales),2)');
      expect(havingExpression('ACoS', 'sb_sd', w)).toBe('ROUND(IFNULL((SUM(cost)/NULLIF(SUM(sales),0))*100,0),2)');
    }
  });

  it('ignores unknown keys, including prototype names', () => {
    expect(havingExpression('constructor', 'sp', '7d')).toBeUndefined();
    expect(buildHavingClause([{ attribute: 'nope', operator: '>', value: 1 }] as never, 'sp').clause).toBe('');
  });
});
