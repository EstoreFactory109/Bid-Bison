const GLOBAL_MIN_BID = 0.02;
const GLOBAL_MAX_BID = 1000;

export function applyPercentageBid(
  currentBid: number,
  percentage: number,
  direction: 'increase' | 'decrease',
  min?: number,
  max?: number,
): number {
  const delta  = (currentBid * percentage) / 100;
  const newBid = direction === 'increase' ? currentBid + delta : currentBid - delta;
  return enforceBidCap(newBid, min, max);
}

export function applyFixedBid(
  currentBid: number,
  amount: number,
  direction: 'increase' | 'decrease',
  min?: number,
  max?: number,
): number {
  const newBid = direction === 'increase' ? currentBid + amount : currentBid - amount;
  return enforceBidCap(newBid, min, max);
}

export function setFixedBid(bid: number, min?: number, max?: number): number {
  return enforceBidCap(bid, min, max);
}

export function enforceBidCap(bid: number, min?: number, max?: number): number {
  const lower = Math.max(min ?? GLOBAL_MIN_BID, GLOBAL_MIN_BID);
  const upper = Math.min(max ?? GLOBAL_MAX_BID, GLOBAL_MAX_BID);
  // Every clamp below is NaN-blind — Math.max(NaN, x) and Math.min(NaN, x) are
  // both NaN — so an unparseable bid used to pass straight through all of them.
  // It then reached the caller as NaN, became `null` on the way to the client
  // via JSON, and would be rejected outright if sent to Amazon. The floor is the
  // safe substitute: it is a valid bid, and it is the least-spend option.
  if (!Number.isFinite(bid)) return lower;
  return Math.round(Math.min(Math.max(bid, lower), upper) * 100) / 100;
}

export function applyDaypartingMultiplier(
  baseBid: number,
  multiplier: number,
  min?: number,
  max?: number,
): number {
  return enforceBidCap(Math.round(baseBid * multiplier * 100) / 100, min, max);
}

export function normalizeSuggestedBid(suggested: Record<string, unknown>): {
  suggested_bid: number;
  range_start:   number;
  range_end:     number;
} {
  return {
    suggested_bid: enforceBidCap(Number(suggested['suggestedBid'] ?? suggested['suggested_bid'] ?? 0)),
    range_start:   enforceBidCap(Number(suggested['rangeStart']   ?? suggested['range_start']   ?? 0)),
    range_end:     enforceBidCap(Number(suggested['rangeEnd']     ?? suggested['range_end']     ?? 0)),
  };
}

export function computeBidFromRule(
  currentBid: number,
  changeType: 'INCREASE' | 'DECREASE' | 'SET_TO',
  value: number,
  valueType: 'PERCENTAGE' | 'FIXED',
  minBid?: number,
  maxBid?: number,
): number {
  if (changeType === 'SET_TO') return setFixedBid(value, minBid, maxBid);
  const direction = changeType === 'INCREASE' ? 'increase' : 'decrease';
  if (valueType === 'PERCENTAGE') return applyPercentageBid(currentBid, value, direction, minBid, maxBid);
  return applyFixedBid(currentBid, value, direction, minBid, maxBid);
}
