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

// ─── the seller's own lower bid is the AI's ceiling ─────────────────────────────
//
// That Mouse (Nov 2026) capped low-stock products at 13p in the Amazon console; the next AI
// check raised one of them to 15p and two more to 14p. A bid a person LOWERED (in Bid Bison,
// by B Mate, or in the console: History source you / bmate / outside) is a ceiling for the AI
// for MANUAL_CAP_HOLD_DAYS: the AI may still lower it, never raise it above that value. A later
// human raise lifts it. Automation (rules, Autopilot, day-parting, max bid, stock guard) never
// sets one.

export const MANUAL_CAP_HOLD_DAYS = 14;
/** History sources that are a person's own decision. */
export const HUMAN_BID_SOURCES = ['you', 'bmate', 'outside'] as const;

export interface ManualCap {
  bid: number;
  /** Unix seconds of the change. */
  at: number;
  source: string;
}

/**
 * The ceiling per keyword/target from History bid rows in time order (oldest first): the
 * newest human change, when it lowered the bid. Rows from other sources are ignored.
 */
export function manualCeilings(rows: Array<Record<string, unknown>>): Map<string, ManualCap> {
  const last = new Map<string, { old: number; bid: number; at: number; source: string }>();
  for (const r of rows) {
    const source = String(r['source'] ?? '');
    if (!(HUMAN_BID_SOURCES as readonly string[]).includes(source)) continue;
    const id = String(r['entity_id'] ?? '');
    const oldBid = Number(r['old_value']);
    const bid = Number(r['new_value']);
    if (!id || !Number.isFinite(bid) || bid <= 0) continue;
    last.set(id, { old: Number.isFinite(oldBid) ? oldBid : Number.NaN, bid, at: Number(r['created_at']) || 0, source });
  }
  const out = new Map<string, ManualCap>();
  for (const [id, c] of last) if (Number.isFinite(c.old) && c.bid < c.old) out.set(id, { bid: c.bid, at: c.at, source: c.source });
  return out;
}

/** "10 Nov", the day a ceiling was set (UTC). */
export function capDay(at: number): string {
  return new Date(at * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}

export function manualCapText(cap: ManualCap, cur: string): string {
  const who = cap.source === 'outside' ? 'in the Amazon console' : cap.source === 'bmate' ? 'by the Bid Bison team' : 'by you';
  return `held at your own bid of ${cur}${cap.bid}, set ${who} on ${capDay(cap.at)}`;
}

/** A raise held at the ceiling. Lowering, or no ceiling, passes through. */
export function applyManualCeiling(currentBid: number, proposedBid: number, cap: ManualCap | undefined): { bid: number; held: boolean } {
  if (!cap || !(proposedBid > currentBid) || proposedBid <= cap.bid + 1e-9) return { bid: proposedBid, held: false };
  return { bid: Math.max(currentBid, cap.bid), held: true };
}

/** The AI's last change was a raise, on or after the seller lowered the bid, that went above it. */
export function raiseBrokeCeiling(prior: Pick<PriorBidChange, 'direction' | 'newBid' | 'date'> | undefined, cap: ManualCap | undefined): boolean {
  if (!prior || !cap || prior.direction !== 'raise') return false;
  return prior.date >= new Date(cap.at * 1000).toISOString().slice(0, 10) && prior.newBid > cap.bid + 1e-9;
}

/**
 * The seller's own bid to go back to, when the AI raised past it and that raise still stands
 * (the tester's case: 13p set in the console, raised to 15p the same day). Null otherwise.
 */
export function manualCapRestore(prior: PriorBidChange | undefined, cap: ManualCap | undefined, currentBid: number, decimals = 2): number | null {
  if (!prior || !cap || !raiseBrokeCeiling(prior, cap)) return null;
  if (Math.abs(currentBid - prior.newBid) > unit(decimals) / 2 + 1e-9) return null;
  return cap.bid < currentBid ? cap.bid : null;
}

/** Log line of that restore; starts with ROLLBACK_PREFIX so it is never rolled back itself. */
export function manualRestoreText(prior: PriorBidChange, cap: ManualCap, cur: string): string {
  return `${ROLLBACK_PREFIX}raise of ${prior.date} (${cur}${prior.oldBid} → ${cur}${prior.newBid}): it went above your own bid of ${cur}${cap.bid} set on ${capDay(cap.at)}`;
}

// ─── spend above what an order is worth, with no order ──────────────────────────
//
// Vitalura (Oct 2026): "collagen peptide powder" spent $19.05 with no order on a $49.99
// product at a 25% target ACoS (an order may cost $12.50), and the AI left it alone because the
// strategy's no-sale tier wants 20 clicks. An AI strategy's no-sale tier now also acts on a
// keyword with no orders whose spend is above the allowed cost per order (expected order value
// x target ACoS), once it has WASTE_MIN_CLICKS clicks. Engine-level, so existing strategies get
// it without rewriting their stored tiers. A keyword with any order never goes through it.

export const WASTE_MIN_CLICKS = 5;
/** A cut taken only because of spend with no sale moves at most this much a check. */
export const WASTE_MAX_STEP_PCT = 20;

/**
 * The bid for a cut made on the spend-with-no-sale signal alone: never more than
 * WASTE_MAX_STEP_PCT below the current bid (a strategy whose no-sale tier sets the floor
 * would otherwise drop a keyword to the floor after 5 clicks). Raises are untouched.
 */
export function wasteStep(currentBid: number, proposedBid: number, decimals: number): number {
  if (!(proposedBid < currentBid)) return proposedBid;
  const f = 10 ** decimals;
  // Rounded like computeNewBid, so a 20% tier action is left exactly as it was.
  const lowest = Math.round(currentBid * (1 - WASTE_MAX_STEP_PCT / 100) * f) / f;
  return Math.max(proposedBid, lowest);
}

type Crit = { attribute?: unknown; operator?: unknown; value?: unknown };
const ORDER_ATTRS = new Set(['unit_ordered', 'total_orders', 'orders']);

/** The strategy tier that cuts keywords with no orders (orders = 0, a cut). */
export function isNoConvertTier(criteria: unknown, bidChangeType: unknown): boolean {
  if (!Array.isArray(criteria)) return false;
  const type = String(bidChangeType ?? '').toUpperCase();
  if (type !== 'DECREASE' && type !== 'SET_TO') return false;
  return criteria.some((c: Crit) => ORDER_ATTRS.has(String(c?.attribute ?? '')) && ['=', '=='].includes(String(c?.operator ?? '')) && Number(c?.value) === 0);
}

/** The tier's own click minimum (clicks >= N), when it has one. */
export function tierMinClicks(criteria: unknown): number | null {
  if (!Array.isArray(criteria)) return null;
  const c = criteria.find((x: Crit) => x?.attribute === 'clicks' && ['>=', '>'].includes(String(x?.operator ?? ''))) as Crit | undefined;
  if (!c) return null;
  const n = Number(c.value);
  return Number.isFinite(n) ? (String(c.operator) === '>' ? n + 1 : n) : null;
}

/** What one order may cost at the target ACoS (percent), or null when either is unknown. */
export function allowedCostPerOrder(orderValue: number | null, targetAcos: number | null): number | null {
  if (!(orderValue != null && orderValue > 0) || !(targetAcos != null && targetAcos > 0)) return null;
  return Math.round(orderValue * targetAcos) / 100;
}

const money = (cur: string, n: number): string => `${cur}${n.toFixed(2)}`;
const clicksText = (n: number): string => `${n} click${n === 1 ? '' : 's'}`;

/**
 * For a keyword the no-sale tier did not match: cut it as waste (`act`), or why it was left.
 * Null when the keyword sold or spent nothing (no reason to give).
 */
export function wasteVerdict(i: {
  clicks: number; spend: number; orders: number; allowedCpo: number | null; minClicks: number | null; cur: string;
}): { act: boolean; reason: string } | null {
  if (i.orders > 0 || !(i.spend > 0)) return null;
  const spent = `${clicksText(i.clicks)}, ${money(i.cur, i.spend)} spent with no sale yet`;
  const under = i.minClicks != null && i.clicks < i.minClicks ? `, under the ${i.minClicks}-click minimum` : '';
  if (i.allowedCpo == null) return { act: false, reason: `${spent}${under} (no order value known to compare the spend with)` };
  if (i.spend > i.allowedCpo) {
    if (i.clicks >= WASTE_MIN_CLICKS) {
      return { act: true, reason: `No sale after ${money(i.cur, i.spend)} spent, more than the ${money(i.cur, i.allowedCpo)} an order may cost at your target ACoS` };
    }
    return { act: false, reason: `${spent}, over the ${money(i.cur, i.allowedCpo)} an order may cost, but only ${clicksText(i.clicks)} so far (the AI waits for ${WASTE_MIN_CLICKS})` };
  }
  return { act: false, reason: `${spent}${under}; spend is under the ${money(i.cur, i.allowedCpo)} an order may cost, so the AI is waiting` };
}

/** Plain words for a raise or cut the AI held back (bid_decisions action `held`). */
export function heldText(note: RaiseDecision['note'] | CutDecision['note'], m: { clicks: number; orders: number; acos: number }, targetAcos: number | null): string | null {
  switch (note) {
    case 'not_enough_evidence': return `Change held: ${m.clicks} clicks and ${m.orders} orders, not enough evidence yet`;
    case 'above_target': return `Raise held: ACoS ${m.acos}% is above the ${targetAcos != null ? `${targetAcos}% ` : ''}target`;
    case 'last_raise_failed': return 'Raise held: the last raise did not pay off';
    case 'last_cut_failed': return 'Cut held: the last cut cost sales';
    default: return null;
  }
}
