/** Agency overview attention rules (utils/agency-overview.util.ts). */
import { describe, it, expect } from 'vitest';
import { attentionOf, toUsd, type ClientMarketInput } from '../../utils/agency-overview.util.js';

const base = (over: Partial<ClientMarketInput> = {}): ClientMarketInput => ({
  marketplaceName: 'US', now: { spend: 100, sales: 500, orders: 20 }, prior: { spend: 100, sales: 500, orders: 20 },
  newestReportDay: '2026-11-29', today: '2026-11-30', reconnectRequired: false, ...over,
});

describe('attentionOf', () => {
  it('has nothing to say about a healthy client', () => {
    expect(attentionOf(base())).toEqual([]);
  });

  it('flags a connection that needs reconnecting, first', () => {
    const a = attentionOf(base({ reconnectRequired: true, now: { spend: 40, sales: 100, orders: 4 } }));
    expect(a[0]).toMatchObject({ kind: 'reconnect', severity: 'high' });
  });

  it('flags no reports and stale reports', () => {
    expect(attentionOf(base({ newestReportDay: null }))).toMatchObject([{ kind: 'no_data' }]);
    expect(attentionOf(base({ newestReportDay: '2026-11-20' }))[0]).toMatchObject({ kind: 'stale_data', severity: 'medium' });
    expect(attentionOf(base({ newestReportDay: '2026-11-27' }))).toEqual([]);
  });

  it('flags no spend, and a big drop in spend', () => {
    expect(attentionOf(base({ now: { spend: 0, sales: 0, orders: 0 } }))[0]).toMatchObject({ kind: 'spend_none', severity: 'high' });
    expect(attentionOf(base({ now: { spend: 40, sales: 200, orders: 8 } })).map((x) => x.kind)).toEqual(['spend_dropped']);
    expect(attentionOf(base({ now: { spend: 60, sales: 300, orders: 12 } }))).toEqual([]);
  });

  it('leaves out spend checks when there was nothing to compare with', () => {
    expect(attentionOf(base({ prior: { spend: 0, sales: 0, orders: 0 } }))).toEqual([]);
  });

  it('flags ACoS getting worse by 15% or more', () => {
    const a = attentionOf(base({ now: { spend: 120, sales: 500, orders: 20 } }));
    expect(a.map((x) => x.kind)).toEqual(['acos_worse']);
    expect(a[0]!.text).toContain('20% to 24%');
  });
});

describe('toUsd', () => {
  it('divides by the rate (currency per USD) and leaves an unknown currency as it is', () => {
    expect(toUsd(150, 'JPY', { JPY: 150 })).toBe(1);
    expect(toUsd(80, 'GBP', { GBP: 0.8 })).toBe(100);
    expect(toUsd(10, 'XXX', {})).toBe(10);
  });
});
