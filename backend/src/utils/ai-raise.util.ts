/**
 * Cautious bid raises for AI strategies. The first impact measurement (Nov 2026,
 * services/ai-impact.service.ts) found the AI's raises cost ACoS without adding sales on both
 * accounts with enough data, while its cuts helped. So a raise now needs evidence, moves in
 * small steps, is not repeated after one that did not pay off, and is taken back when it
 * made things worse. Lowering is unchanged. Pure, for the tests.
 */

import type { Verdict } from './ai-check.util.js';

/** A raise needs at least this many clicks and orders in the rule's window. */
export const RAISE_MIN_CLICKS = 20;
export const RAISE_MIN_ORDERS = 2;
/** At most this much higher per change. */
export const RAISE_MAX_STEP_PCT = 15;

/** The AI's last change to this keyword and the verdict on it (AiCheck.prior). */
export interface PriorBidChange {
  verdict: Verdict;
  direction: 'raise' | 'lower';
  oldBid: number;
  newBid: number;
  date: string;
}

const unit = (decimals: number): number => 1 / 10 ** decimals;
const floorTo = (n: number, decimals: number): number => Math.floor(n * 10 ** decimals + 1e-9) / 10 ** decimals;

/**
 * The bid to go back to when the last change was a raise judged `worse` and the bid still
 * stands where that raise put it; null otherwise (someone has moved it since, or it worked).
 */
export function rollbackBid(prior: PriorBidChange | undefined, currentBid: number, decimals = 2): number | null {
  if (!prior || prior.direction !== 'raise' || prior.verdict !== 'worse') return null;
  if (!(prior.oldBid > 0) || prior.oldBid >= currentBid) return null;
  if (Math.abs(currentBid - prior.newBid) > unit(decimals) / 2 + 1e-9) return null;
  return prior.oldBid;
}

export interface RaiseInput {
  currentBid: number;
  proposedBid: number;
  clicks: number;
  orders: number;
  /** ACoS in percent over the rule's window; 0 or below when there were no sales. */
  acos: number;
  /** The strategy's target ACoS in percent, when it has one. */
  targetAcos: number | null;
  prior?: PriorBidChange;
  decimals?: number;
}

export interface RaiseDecision {
  bid: number;
  /** Why the raise was refused or made smaller; null when it went through as proposed. */
  note: 'last_raise_failed' | 'not_enough_evidence' | 'above_target' | 'step_capped' | null;
}

/** The raise to send. Anything that is not a raise passes through untouched. */
export function cautiousRaise(i: RaiseInput): RaiseDecision {
  const d = i.decimals ?? 2;
  if (!(i.proposedBid > i.currentBid)) return { bid: i.proposedBid, note: null };
  if (i.prior && i.prior.direction === 'raise' && (i.prior.verdict === 'worse' || i.prior.verdict === 'flat')) {
    return { bid: i.currentBid, note: 'last_raise_failed' };
  }
  if (i.clicks < RAISE_MIN_CLICKS || i.orders < RAISE_MIN_ORDERS) return { bid: i.currentBid, note: 'not_enough_evidence' };
  if (i.targetAcos && i.targetAcos > 0 && i.acos > i.targetAcos) return { bid: i.currentBid, note: 'above_target' };
  const cap = floorTo(i.currentBid * (1 + RAISE_MAX_STEP_PCT / 100), d);
  if (i.proposedBid > cap) {
    return cap > i.currentBid ? { bid: cap, note: 'step_capped' } : { bid: i.currentBid, note: 'step_capped' };
  }
  return { bid: i.proposedBid, note: null };
}

/** Seller-readable reason for a rollback, for the change log and History. */
export function rollbackText(prior: PriorBidChange, cur: string): string {
  return `Rolled back the raise of ${prior.date} (${cur}${prior.oldBid} → ${cur}${prior.newBid}): it brought spend without enough sales`;
}
