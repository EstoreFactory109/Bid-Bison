/**
 * Cautious bid raises for AI strategies. The first impact measurement (Nov 2026,
 * services/ai-impact.service.ts) found the AI's raises cost ACoS without adding sales on both
 * accounts with enough data, while its cuts helped. So a raise now needs evidence, moves in
 * small steps, is not repeated after one that did not pay off, and is taken back when it
 * made things worse.
 *
 * Cuts got the same treatment after the second measurement (12 Nov 2026): on Jack, lowering a
 * keyword that had NO sales never once made things worse (13 worked, 14 flat), while lowering
 * a keyword that sold went wrong 39 times against 14 that worked. So a cut on a keyword that
 * sells needs evidence, moves at most CUT_MAX_STEP_PCT, is not repeated after one that cost
 * sales, and is taken back when it did. Cuts on keywords with no sales are unchanged.
 *
 * And a rule that RAISES never lowers a bid (directionGuard): a bid already above the
 * strategy ceiling or the placement-adjusted limit used to be pulled down by "Keep cheap
 * winners" ($1.15 to $0.83 on a winning keyword, Best Connections, Nov 2026). Pure, for the tests.
 */

import type { Verdict } from './ai-check.util.js';

/** A raise needs at least this many clicks and orders in the rule's window. */
export const RAISE_MIN_CLICKS = 20;
export const RAISE_MIN_ORDERS = 2;
/** At most this much higher per change. */
export const RAISE_MAX_STEP_PCT = 15;

/** A cut on a keyword that sells needs this many clicks in the rule window... */
export const CUT_MIN_CLICKS = 20;
/** ...and 2+ orders, or, with a single order (an ACoS read from one sale is noise), this many clicks. */
export const CUT_MIN_ORDERS = 2;
export const CUT_ONE_ORDER_MIN_CLICKS = 30;
/** At most this much lower per change, for a keyword that sells. */
export const CUT_MAX_STEP_PCT = 10;

/** The AI's last change to this keyword and the verdict on it (AiCheck.prior). */
export interface PriorBidChange {
  verdict: Verdict;
  direction: 'raise' | 'lower';
  oldBid: number;
  newBid: number;
  date: string;
  /** This change was itself a rollback; a rollback is never rolled back (no ping-pong). */
  rollback?: boolean;
}

const unit = (decimals: number): number => 1 / 10 ** decimals;
const floorTo = (n: number, decimals: number): number => Math.floor(n * 10 ** decimals + 1e-9) / 10 ** decimals;

const ceilTo = (n: number, decimals: number): number => Math.ceil(n * 10 ** decimals - 1e-9) / 10 ** decimals;

/**
 * The bid to go back to when the AI's last change (a raise OR a cut) was judged `worse` and
 * the bid still stands where that change put it; null otherwise (someone has moved it since,
 * it worked, or it was itself a rollback).
 */
export function rollbackBid(prior: PriorBidChange | undefined, currentBid: number, decimals = 2): number | null {
  if (!prior || prior.verdict !== 'worse' || prior.rollback) return null;
  if (!(prior.oldBid > 0)) return null;
  if (prior.direction === 'raise' && prior.oldBid >= currentBid) return null;
  if (prior.direction === 'lower' && prior.oldBid <= currentBid) return null;
  if (Math.abs(currentBid - prior.newBid) > unit(decimals) / 2 + 1e-9) return null;
  return prior.oldBid;
}

export type RuleDirection = 'INCREASE' | 'DECREASE' | 'SET_TO' | string;

/**
 * A rule moves a bid only the way it says: a raise rule never lowers it, a cut rule never
 * raises it. Caps (strategy ceiling, max affordable bid, placement hold) used to turn a raise
 * of a bid already above them into a cut. The account max bid is still enforced on its own
 * (capBidsForAmazon at send, maxBidService after each sync).
 */
export function directionGuard(ruleType: RuleDirection, currentBid: number, proposedBid: number): number {
  if (ruleType === 'INCREASE' && proposedBid < currentBid) return currentBid;
  if (ruleType === 'DECREASE' && proposedBid > currentBid) return currentBid;
  return proposedBid;
}

export interface CutInput {
  currentBid: number;
  proposedBid: number;
  clicks: number;
  orders: number;
  prior?: PriorBidChange;
  decimals?: number;
}

export interface CutDecision {
  bid: number;
  /** Why the cut was refused or made smaller; null when it went through as proposed. */
  note: 'last_cut_failed' | 'not_enough_evidence' | 'step_capped' | null;
}

/** The cut to send. Anything that is not a cut, or a cut on a keyword with no orders, passes through. */
export function cautiousCut(i: CutInput): CutDecision {
  const d = i.decimals ?? 2;
  if (!(i.proposedBid < i.currentBid) || !(i.orders > 0)) return { bid: i.proposedBid, note: null };
  if (i.prior && i.prior.direction === 'lower' && i.prior.verdict === 'worse') {
    return { bid: i.currentBid, note: 'last_cut_failed' };
  }
  if (i.clicks < CUT_MIN_CLICKS) return { bid: i.currentBid, note: 'not_enough_evidence' };
  if (i.orders < CUT_MIN_ORDERS && i.clicks < CUT_ONE_ORDER_MIN_CLICKS) return { bid: i.currentBid, note: 'not_enough_evidence' };
  const floor = ceilTo(i.currentBid * (1 - CUT_MAX_STEP_PCT / 100), d);
  if (i.proposedBid < floor) {
    return floor < i.currentBid ? { bid: floor, note: 'step_capped' } : { bid: i.currentBid, note: 'step_capped' };
  }
  return { bid: i.proposedBid, note: null };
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
  return prior.direction === 'lower'
    ? `Rolled back the cut of ${prior.date} (${cur}${prior.oldBid} → ${cur}${prior.newBid}): it cost sales`
    : `Rolled back the raise of ${prior.date} (${cur}${prior.oldBid} → ${cur}${prior.newBid}): it brought spend without enough sales`;
}

/** Log rows written by rollbackText start with this. */
export const ROLLBACK_PREFIX = 'Rolled back the ';

/**
 * The change line for the log and History. When the AI sent a different step than the rule
 * asked for (made smaller), it says what was really sent, never the rule's own percentage.
 */
export function changeText(ruleLabel: string, cur: string, oldBid: number, newBid: number, adjusted: boolean): string {
  if (!adjusted) return `Bid ${ruleLabel}: ${cur}${oldBid} → ${cur}${newBid}`;
  const pct = oldBid > 0 ? Math.round(Math.abs(newBid / oldBid - 1) * 100) : 0;
  const verb = newBid > oldBid ? 'INCREASE' : 'DECREASE';
  return `Bid ${verb} ${pct}% (smaller step than the rule's ${ruleLabel.replace(/^(INCREASE|DECREASE|SET_TO) /, '')}, to be safe): ${cur}${oldBid} → ${cur}${newBid}`;
}
