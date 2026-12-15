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

/** A raise needs at least this many clicks and orders in the rule's window... */
export const RAISE_MIN_CLICKS = 20;
export const RAISE_MIN_ORDERS = 2;
/**
 * ...or, when ACoS is well under target (at most RAISE_EASY_ACOS_SHARE of it), this many
 * clicks and one order (ad expert, Nov 2026: the 20/2 rule meant small accounts never got a raise).
 */
export const RAISE_EASY_MIN_CLICKS = 10;
export const RAISE_EASY_MIN_ORDERS = 1;
export const RAISE_EASY_ACOS_SHARE = 0.7;
/**
 * The step grows with how far under target the keyword is: RAISE_MIN_STEP_PCT when ACoS is close
 * to target (RAISE_CLOSE_SHARE of it or more), RAISE_MAX_STEP_PCT when it is RAISE_FAR_SHARE or
 * less, in between on a straight line. Without a target, the small step.
 */
export const RAISE_MIN_STEP_PCT = 10;
export const RAISE_MAX_STEP_PCT = 25;
export const RAISE_CLOSE_SHARE = 0.9;
export const RAISE_FAR_SHARE = 0.5;

/** A cut on a keyword that sells needs this many clicks in the rule window... */
export const CUT_MIN_CLICKS = 20;
/** ...and 2+ orders, or, with a single order (an ACoS read from one sale is noise), this many clicks. */
export const CUT_MIN_ORDERS = 2;
export const CUT_ONE_ORDER_MIN_CLICKS = 30;
/**
 * The step for a keyword that sells, from how far over target it is (ACoS / target):
 * CUT_MIN_STEP_PCT at CUT_CLOSE_RATIO or under, CUT_MAX_STEP_PCT at CUT_FAR_RATIO or over, in
 * between on a straight line. Without a target, the small step (ad expert, Nov 2026: -10% was
 * too slow on keywords far over target).
 */
export const CUT_MIN_STEP_PCT = 10;
export const CUT_MAX_STEP_PCT = 25;
export const CUT_CLOSE_RATIO = 1.25;
export const CUT_FAR_RATIO = 2;
/**
 * Just over target (ad expert, Nov 2026): no cut at all on a keyword that sells under
 * CUT_NO_CUT_RATIO x target, and CUT_SMALL_STEP_PCT between that and CUT_CLOSE_RATIO.
 */
export const CUT_NO_CUT_RATIO = 1.1;
export const CUT_SMALL_STEP_PCT = 5;

/**
 * A cut on a keyword with NO orders moves at most this much a check, and at most
 * NO_SALE_EARLY_MAX_STEP_PCT while the AI is new on the account (EARLY_DAYS since its first
 * check). A strategy's no-sale tier used to drop such keywords straight to the floor
 * (a new account, Nov 2026: 0.35-0.40 to 0.02 in the first days).
 */
export const NO_SALE_MAX_STEP_PCT = 40;
export const NO_SALE_EARLY_MAX_STEP_PCT = 25;
export const EARLY_DAYS = 21;

/**
 * After a change is rolled back, the AI does not move that keyword the same way again for
 * ROLLBACK_BLOCK_DAYS, and then only by half its usual step until ROLLBACK_HALF_STEP_DAYS.
 */
export const ROLLBACK_BLOCK_DAYS = 30;
export const ROLLBACK_HALF_STEP_DAYS = 60;

/** The last rollback on a keyword: which way the undone change went, and when. */
export interface RollbackMark {
  undid: 'raise' | 'lower';
  /** Days since the rollback. */
  daysAgo: number;
}

/** What a rollback means for a move in `direction` now: blocked, half step, or nothing. */
export function rollbackLimit(mark: RollbackMark | undefined, direction: 'raise' | 'lower'): 'blocked' | 'half' | null {
  if (!mark || mark.undid !== direction) return null;
  if (mark.daysAgo < ROLLBACK_BLOCK_DAYS) return 'blocked';
  if (mark.daysAgo < ROLLBACK_HALF_STEP_DAYS) return 'half';
  return null;
}

/** A straight line from `lo` to `hi` as `x` goes from `x0` to `x1` (clamped). */
function along(x: number, x0: number, x1: number, lo: number, hi: number): number {
  if (x1 === x0) return lo;
  const t = Math.min(1, Math.max(0, (x - x0) / (x1 - x0)));
  return lo + (hi - lo) * t;
}

/** The raise step (percent) for a keyword at `acos` against `target`. */
export function raiseStepPct(acos: number, target: number | null): number {
  if (!target || !(target > 0) || !(acos > 0)) return RAISE_MIN_STEP_PCT;
  return Math.round(along(acos / target, RAISE_CLOSE_SHARE, RAISE_FAR_SHARE, RAISE_MIN_STEP_PCT, RAISE_MAX_STEP_PCT));
}

/** The cut step (percent) for a keyword that sells, at `acos` against `target`. */
export function cutStepPct(acos: number, target: number | null): number {
  if (!target || !(target > 0) || !(acos > 0)) return CUT_MIN_STEP_PCT;
  const ratio = acos / target;
  if (ratio < CUT_NO_CUT_RATIO) return 0;
  if (ratio < CUT_CLOSE_RATIO) return CUT_SMALL_STEP_PCT;
  return Math.round(along(acos / target, CUT_CLOSE_RATIO, CUT_FAR_RATIO, CUT_MIN_STEP_PCT, CUT_MAX_STEP_PCT));
}

/**
 * The bid at which the keyword would sit on target: CPC x target / ACoS (ad expert, Nov 2026).
 * Null when any of them is unknown or the keyword is not over target.
 */
export function idealCutBid(cpc: number, acos: number, target: number | null): number | null {
  if (!(cpc > 0) || !(acos > 0) || !target || !(target > 0) || acos <= target) return null;
  return (cpc * target) / acos;
}

/** The most a cut on a keyword with no orders may take: the early step in the AI's first weeks. */
export function noSaleStepPct(early: boolean): number {
  return early ? NO_SALE_EARLY_MAX_STEP_PCT : NO_SALE_MAX_STEP_PCT;
}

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

/**
 * A raise judged worse is NOT taken back while the keyword sells at or under the target ACoS
 * now (replay, 15 Dec 2026: since 24 Nov most AI cuts on keywords selling under target were
 * rollbacks of raises a noisy verdict had called worse, e.g. 14 orders at 8.85% ACoS against a
 * 12% target cut back a penny; cuts of selling keywords lost sales against the comparison group).
 */
export function raiseStillPays(
  prior: Pick<PriorBidChange, 'direction'> | undefined,
  now: { orders: number; acos: number },
  targetAcos: number | null,
): boolean {
  if (!prior || prior.direction !== 'raise') return false;
  if (!targetAcos || !(targetAcos > 0)) return false;
  return now.orders > 0 && now.acos > 0 && now.acos <= targetAcos;
}

export type RuleDirection ='INCREASE' | 'DECREASE' | 'SET_TO' | string;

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

/**
 * Learning period (ad expert, Nov 2026): when the AI starts on an account it first watches.
 * WATCH_NEW_ACCOUNT_DAYS when the account signed up less than NEW_ACCOUNT_DAYS before the AI's
 * first check, else WATCH_EXISTING_DAYS (an existing account already has history). During it the
 * AI only cuts severe bleeders, by at most WATCH_MAX_CUT_PCT; everything else it would have done
 * is reported, not sent. Search terms are still blocked as negatives.
 */
export const WATCH_NEW_ACCOUNT_DAYS = 14;
export const WATCH_EXISTING_DAYS = 7;
export const NEW_ACCOUNT_DAYS = 14;
export const WATCH_MAX_CUT_PCT = 25;
/** Severe bleeder: no order and spend above this many times what an order may cost... */
export const SEVERE_SPEND_MULT = 3;
/** ...or ACoS above this many times the target with SEVERE_MIN_CLICKS+ clicks. */
export const SEVERE_ACOS_MULT = 3;
export const SEVERE_MIN_CLICKS = 20;

/** Days of watching for an account whose AI started at `aiStartSec` (unix seconds). */
export function watchDaysFor(aiStartSec: number, accountCreatedSec: number | null | undefined): number {
  if (!accountCreatedSec || !(accountCreatedSec > 0)) return WATCH_EXISTING_DAYS;
  return aiStartSec - accountCreatedSec < NEW_ACCOUNT_DAYS * 86_400 ? WATCH_NEW_ACCOUNT_DAYS : WATCH_EXISTING_DAYS;
}

/** A keyword the AI may cut even while it is only watching. */
export function isSevereBleeder(i: {
  clicks: number; orders: number; spend: number; acos: number; targetAcos: number | null; allowedCpo: number | null;
}): boolean {
  if (!(i.orders > 0)) return i.allowedCpo != null && i.allowedCpo > 0 && i.spend > SEVERE_SPEND_MULT * i.allowedCpo;
  return i.targetAcos != null && i.targetAcos > 0 && i.clicks >= SEVERE_MIN_CLICKS && i.acos > SEVERE_ACOS_MULT * i.targetAcos;
}

/** A severe bleeder's cut while watching: at most WATCH_MAX_CUT_PCT, never below the floor. */
export function watchOnlyCut(currentBid: number, proposedBid: number, decimals = 2, floor = 0): number {
  const low = Math.max(ceilTo(currentBid * (1 - WATCH_MAX_CUT_PCT / 100), decimals), floor);
  return Math.min(currentBid, Math.max(proposedBid, low));
}

/** The report line for a change the AI would have made while watching. */
export function watchText(direction: 'raise' | 'lower', cur: string, oldBid: number, newBid: number, until: number): string {
  const d = new Date(until * 1000).toISOString().slice(0, 10);
  return `Learning period until ${d}: the AI would have ${direction === 'raise' ? 'raised' : 'lowered'} this bid from ${cur}${oldBid} to ${cur}${newBid}`;
}

export interface CutInput {
  currentBid: number;
  proposedBid: number;
  clicks: number;
  orders: number;
  prior?: PriorBidChange;
  decimals?: number;
  /** ACoS (percent) and CPC over the rule window, and the strategy's target ACoS: the ideal bid. */
  acos?: number;
  cpc?: number;
  targetAcos?: number | null;
  /** The lowest bid that may be sent (marketplace / learned minimum). */
  floor?: number;
  /** The AI is in its first weeks on the account (EARLY_DAYS). */
  early?: boolean;
  /** A rollback of an earlier cut limits this one (rollbackLimit). */
  rollback?: 'blocked' | 'half' | null;
}

export interface CutDecision {
  bid: number;
  /** Why the cut was refused or made smaller; null when it went through as proposed. */
  note: 'last_cut_failed' | 'not_enough_evidence' | 'step_capped' | 'rolled_back_recently' | 'near_target' | null;
}

/**
 * The cut to send. Anything that is not a cut passes through. A keyword with no orders only has
 * its step limited (noSaleStepPct). A keyword that sells needs evidence, and moves towards the
 * bid that would put it on target (idealCutBid), at most cutStepPct a check.
 */
export function cautiousCut(i: CutInput): CutDecision {
  const d = i.decimals ?? 2;
  if (!(i.proposedBid < i.currentBid)) return { bid: i.proposedBid, note: null };
  if (i.rollback === 'blocked') return { bid: i.currentBid, note: 'rolled_back_recently' };
  const half = i.rollback === 'half' ? 0.5 : 1;
  const lowest = (pct: number): number => Math.max(ceilTo(i.currentBid * (1 - (pct * half) / 100), d), i.floor ?? 0);
  if (!(i.orders > 0)) {
    const low = lowest(noSaleStepPct(Boolean(i.early)));
    if (i.proposedBid >= low) return { bid: i.proposedBid, note: null };
    return low < i.currentBid ? { bid: low, note: 'step_capped' } : { bid: i.currentBid, note: 'step_capped' };
  }
  if (i.prior && i.prior.direction === 'lower' && i.prior.verdict === 'worse') {
    return { bid: i.currentBid, note: 'last_cut_failed' };
  }
  if (i.clicks < CUT_MIN_CLICKS) return { bid: i.currentBid, note: 'not_enough_evidence' };
  if (i.orders < CUT_MIN_ORDERS && i.clicks < CUT_ONE_ORDER_MIN_CLICKS) return { bid: i.currentBid, note: 'not_enough_evidence' };
  const target = i.targetAcos ?? null;
  const step = cutStepPct(i.acos ?? 0, target);
  if (step <= 0) return { bid: i.currentBid, note: 'near_target' };
  // From the lower of the window's CPC and today's bid: a CPC above the bid (a recent cut, or
  // placement boosts) put the ideal above the bid and the keyword was never cut (review, Nov 2026).
  const base = i.cpc != null && i.cpc > 0 ? Math.min(i.cpc, i.currentBid) : i.currentBid;
  const ideal = idealCutBid(base, i.acos ?? 0, target);
  const low = lowest(step);
  // Towards the bid that would put the keyword on target, never further than one step.
  const want = ideal != null ? Math.max(ceilTo(ideal, d), i.floor ?? 0) : i.proposedBid;
  if (want >= i.currentBid) return { bid: i.currentBid, note: null };
  if (want < low) return low < i.currentBid ? { bid: low, note: 'step_capped' } : { bid: i.currentBid, note: 'step_capped' };
  return { bid: want, note: ideal != null && want !== i.proposedBid ? 'step_capped' : null };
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
  /** A rollback of an earlier raise limits this one (rollbackLimit). */
  rollback?: 'blocked' | 'half' | null;
}

export interface RaiseDecision {
  bid: number;
  /** Why the raise was refused or made smaller; null when it went through as proposed. */
  note: 'last_raise_failed' | 'not_enough_evidence' | 'above_target' | 'step_capped' | 'rolled_back_recently' | null;
}

/** Enough evidence for a raise: 20 clicks and 2 orders, or 10 clicks and 1 order well under target. */
export function raiseHasEvidence(clicks: number, orders: number, acos: number, target: number | null): boolean {
  if (clicks >= RAISE_MIN_CLICKS && orders >= RAISE_MIN_ORDERS) return true;
  return clicks >= RAISE_EASY_MIN_CLICKS && orders >= RAISE_EASY_MIN_ORDERS
    && target != null && target > 0 && acos > 0 && acos <= target * RAISE_EASY_ACOS_SHARE;
}

/** The raise to send. Anything that is not a raise passes through untouched. */
export function cautiousRaise(i: RaiseInput): RaiseDecision {
  const d = i.decimals ?? 2;
  if (!(i.proposedBid > i.currentBid)) return { bid: i.proposedBid, note: null };
  if (i.prior && i.prior.direction === 'raise' && (i.prior.verdict === 'worse' || i.prior.verdict === 'flat')) {
    return { bid: i.currentBid, note: 'last_raise_failed' };
  }
  if (i.rollback === 'blocked') return { bid: i.currentBid, note: 'rolled_back_recently' };
  if (!raiseHasEvidence(i.clicks, i.orders, i.acos, i.targetAcos)) return { bid: i.currentBid, note: 'not_enough_evidence' };
  if (i.targetAcos && i.targetAcos > 0 && i.acos > i.targetAcos) return { bid: i.currentBid, note: 'above_target' };
  const step = raiseStepPct(i.acos, i.targetAcos) * (i.rollback === 'half' ? 0.5 : 1);
  const cap = floorTo(i.currentBid * (1 + step / 100), d);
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
 * asked for, it says what was really sent, never the rule's own percentage: a smaller step "to be
 * safe", or (a keyword that sells, far over target) a step towards the bid that puts it on target.
 * `proposedBid` = what the rule asked for; without it a different step reads as a smaller one.
 */
export function changeText(ruleLabel: string, cur: string, oldBid: number, newBid: number, adjusted: boolean, proposedBid?: number): string {
  if (!adjusted) return `Bid ${ruleLabel}: ${cur}${oldBid} → ${cur}${newBid}`;
  const pct = oldBid > 0 ? Math.round(Math.abs(newBid / oldBid - 1) * 100) : 0;
  const verb = newBid > oldBid ? 'INCREASE' : 'DECREASE';
  const rule = ruleLabel.replace(/^(INCREASE|DECREASE|SET_TO) /, '');
  const larger = proposedBid != null && Math.abs(newBid - oldBid) > Math.abs(proposedBid - oldBid) + 1e-9;
  // A placement hold can make the rule's own step larger than its label, so a smaller step is
  // not said to be smaller than the label's number.
  const why = larger ? `instead of the rule's ${rule}, towards the bid that puts it on your target ACoS` : 'a smaller step than the rule asked for, to be safe';
  return `Bid ${verb} ${pct}% (${why}): ${cur}${oldBid} → ${cur}${newBid}`;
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

/**
 * Keywords whose NEWEST bid change in the rows was made by a person (History rows, oldest first).
 * The AI leaves them alone for MANUAL_CAP_HOLD_DAYS, raises and cuts alike (ad expert, Nov 2026:
 * respect the seller's raises too, not only their cuts). A later AI or rule change ends it.
 */
export function manuallyChanged(rows: Array<Record<string, unknown>>): Set<string> {
  const lastHuman = new Map<string, boolean>();
  for (const r of rows) {
    const id = String(r['entity_id'] ?? '');
    if (!id) continue;
    lastHuman.set(id, (HUMAN_BID_SOURCES as readonly string[]).includes(String(r['source'] ?? '')));
  }
  return new Set([...lastHuman].filter(([, human]) => human).map(([id]) => id));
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

/**
 * The fewest clicks before a keyword with no sale counts as waste: WASTE_CVR_FACTOR / the
 * account's conversion rate, never under WASTE_MIN_CLICKS (ad expert, Nov 2026: at a 10%
 * conversion rate 5 clicks with no order is normal).
 */
export const WASTE_MIN_CLICKS = 10;
export const WASTE_CVR_FACTOR = 1.5;

/** The waste click threshold for an account converting `cvr` (orders / clicks, 0..1); null = unknown. */
export function wasteMinClicks(cvr: number | null | undefined): number {
  if (!(cvr != null && cvr > 0)) return WASTE_MIN_CLICKS;
  return Math.max(WASTE_MIN_CLICKS, Math.ceil(WASTE_CVR_FACTOR / cvr));
}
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
  /** The account's waste click threshold (wasteMinClicks); WASTE_MIN_CLICKS when not given. */
  wasteClicks?: number;
}): { act: boolean; reason: string } | null {
  const need = i.wasteClicks ?? WASTE_MIN_CLICKS;
  if (i.orders > 0 || !(i.spend > 0)) return null;
  const spent = `${clicksText(i.clicks)}, ${money(i.cur, i.spend)} spent with no sale yet`;
  const under = i.minClicks != null && i.clicks < i.minClicks ? `, under the ${i.minClicks}-click minimum` : '';
  if (i.allowedCpo == null) return { act: false, reason: `${spent}${under} (no order value known to compare the spend with)` };
  if (i.spend > i.allowedCpo) {
    if (i.clicks >= need) {
      return { act: true, reason: `No sale after ${money(i.cur, i.spend)} spent, more than the ${money(i.cur, i.allowedCpo)} an order may cost at your target ACoS` };
    }
    return { act: false, reason: `${spent}, over the ${money(i.cur, i.allowedCpo)} an order may cost, but only ${clicksText(i.clicks)} so far (the AI waits for ${need})` };
  }
  return { act: false, reason: `${spent}${under}; spend is under the ${money(i.cur, i.allowedCpo)} an order may cost, so the AI is waiting` };
}

/** Plain words for a raise or cut the AI held back (bid_decisions action `held`). */
/** The held line for a raise the safety check stopped (Autopilot spend check or monthly budget). */
export const RAISES_STOPPED_TEXT = 'Raise held: raises paused by the safety check';

/**
 * Why a change the AI worked out did not go through, for a "Did not go through" row of the
 * check report (one per keyword). The first that applies wins: Amazon's refusal, then the seller's
 * own lower bid, the learning period, then the raise / cut guard that stopped it. Pure.
 */
export function notAppliedText(c: {
  refused?: string | null;
  manualHeld?: boolean;
  watchHeld?: boolean;
  raiseNote?: string | null;
  cutNote?: string | null;
}): string {
  if (c.refused != null) return c.refused ? `Amazon refused the change: ${c.refused}` : 'Amazon refused the change';
  if (c.manualHeld) return 'Held at your own lower bid, set in the last 14 days';
  if (c.watchHeld) return 'Learning period: the AI is only watching on this account for now';
  const note = c.raiseNote ?? c.cutNote;
  const what = c.raiseNote ? 'raise' : 'cut';
  switch (note) {
    case 'safety_check': return RAISES_STOPPED_TEXT;
    case 'step_capped': return `The ${what} came out too small to move the bid`;
    case 'not_enough_evidence': return `The ${what} was held: not enough clicks and orders yet`;
    case 'above_target': return 'The raise was held: ACoS is above the target';
    case 'near_target': return 'The cut was held: ACoS is close to the target';
    case 'last_raise_failed': return 'The raise was held: the last raise did not pay off';
    case 'last_cut_failed': return 'The cut was held: the last cut cost sales';
    case 'rolled_back_recently': return `The ${what} was held: the AI took back the same kind of change here less than ${ROLLBACK_BLOCK_DAYS} days ago`;
    default: return 'A limit kept the bid where it was';
  }
}

export function heldText(note: RaiseDecision['note'] | CutDecision['note'], m: { clicks: number; orders: number; acos: number }, targetAcos: number | null): string | null {
  switch (note) {
    case 'not_enough_evidence': return `Change held: ${m.clicks} clicks and ${m.orders} orders, not enough evidence yet`;
    case 'above_target': return `Raise held: ACoS ${m.acos}% is above the ${targetAcos != null ? `${targetAcos}% ` : ''}target`;
    case 'last_raise_failed': return 'Raise held: the last raise did not pay off';
    case 'last_cut_failed': return 'Cut held: the last cut cost sales';
    case 'near_target': return `Cut held: ACoS ${m.acos}% is within 10% of the ${targetAcos != null ? `${targetAcos}% ` : ''}target`;
    case 'rolled_back_recently': return `Change held: the AI took back the same kind of change on this keyword less than ${ROLLBACK_BLOCK_DAYS} days ago`;
    default: return null;
  }
}
