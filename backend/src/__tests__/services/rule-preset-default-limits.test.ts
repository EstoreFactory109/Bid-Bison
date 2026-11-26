/**
 * Bid limits a seller leaves empty on an AI strategy are worked out in the marketplace's own
 * currency (Meena Khanna, India, Nov 2026: the dollar default 2.50 became a Rs 2.50 ceiling and
 * an AI cut took a Rs 8 bid to Rs 2.50).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../services/autopilot.service.js', async (orig) => ({
  ...(await orig<typeof import('../../services/autopilot.service.js')>()),
  autopilotService: { bidStats: vi.fn() },
}));

import { withDefaultBidLimits } from '../../services/rule-preset.service.js';
import { autopilotService } from '../../services/autopilot.service.js';

const IN = 'A21TJRUUN4KGV';

describe('AI strategy bid limits left empty', () => {
  beforeEach(() => {
    vi.mocked(autopilotService.bidStats).mockResolvedValue({ cpc: 11.17, orderValue: null, cvr: null, orders: 0 } as never);
  });

  it('come from the account\'s own clicks, in its currency (India: ceiling 3 x Rs 11.17, not 2.50)', async () => {
    const r = await withDefaultBidLimits('db', IN, { target_acos: 30 } as { target_acos: number; bid_floor?: number; bid_ceiling?: number });
    expect(r.bid_ceiling).toBeGreaterThan(30);
    expect(r.bid_floor).toBeGreaterThan(0);
  });

  it('keep what the seller typed', async () => {
    const r = await withDefaultBidLimits('db', IN, { target_acos: 30, bid_floor: 2, bid_ceiling: 15 });
    expect(r).toMatchObject({ bid_floor: 2, bid_ceiling: 15 });
    expect(autopilotService.bidStats).not.toHaveBeenCalled();
  });

  it('fill only the missing one', async () => {
    const r = await withDefaultBidLimits('db', IN, { target_acos: 30, bid_floor: 3 } as { target_acos: number; bid_floor?: number; bid_ceiling?: number });
    expect(r.bid_floor).toBe(3);
    expect(r.bid_ceiling).toBeGreaterThan(6);
  });
});
