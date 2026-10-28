import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/db.js', () => ({ db: {}, pool: {} }));

import { breakerKpis, shouldTripCircuitBreaker } from '../../services/autopilot.service.js';
import { establishedPoints, daypartingBreaker } from '../../services/dayparting-autopilot.service.js';

const k = (spend: number, sales: number) => ({ kpi: { spend, sales, clicks: 0, impressions: 0, orders: 0, acos: sales > 0 ? (spend / sales) * 100 : 0, roas: 0 } as never });

describe('breakerKpis: a launch is not a fault', () => {
  it('leaves campaigns under 14 days out, so 29 new auto campaigns do not trip it', () => {
    const recent = new Map<string, ReturnType<typeof k>>([['old', k(100, 600)]]);
    const prior = new Map<string, ReturnType<typeof k>>([['old', k(100, 600)]]);
    for (let i = 0; i < 29; i++) recent.set(`new${i}`, k(3, 6));
    const all = shouldTripCircuitBreaker(
      { ...(k(187, 774).kpi as object), spend: 187, acos: 24.2 } as never, { ...(k(100, 600).kpi as object), spend: 100, acos: 16.4 } as never,
    );
    expect(all.trip).toBe(true);
    const age = (id: string) => (id.startsWith('new') ? 9 : 400);
    const b = breakerKpis(recent as never, prior as never, age);
    expect(b.excluded).toBe(29);
    expect(shouldTripCircuitBreaker(b.recent7, b.prior7).trip).toBe(false);
  });

  it('without a start date, a campaign that did not spend the week before counts as new', () => {
    const b = breakerKpis(new Map([['x', k(50, 10)], ['y', k(10, 50)]]) as never, new Map([['y', k(10, 50)]]) as never, () => null);
    expect(b.excluded).toBe(1);
    expect(b.recent7.spend).toBe(10);
  });

  it('still trips on established campaigns that got worse', () => {
    const b = breakerKpis(new Map([['a', k(200, 400)]]) as never, new Map([['a', k(100, 500)]]) as never, () => 90);
    expect(shouldTripCircuitBreaker(b.recent7, b.prior7).trip).toBe(true);
  });
});

describe('day-parting breaker: same rule', () => {
  const now = Date.parse('2026-10-21T12:00:00Z');
  const at = (daysAgo: number, cost: number, sales: number) => ({ timeWindowStart: new Date(now - daysAgo * 86_400_000).toISOString(), clicks: 1, cost, sales, orders: 1 });
  it('ignores campaigns whose stream data starts inside the last 14 days', () => {
    const old = [at(20, 10, 60), at(10, 10, 60), at(3, 10, 60)];
    const launched = [at(5, 50, 20), at(2, 50, 20)];
    expect(daypartingBreaker([...old, ...launched], now).trip).toBe(true);
    expect(daypartingBreaker(establishedPoints([old, launched], now), now).trip).toBe(false);
  });
});
