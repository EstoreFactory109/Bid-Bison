/**
 * Tests for the two functions that decide what Undo actually sends to Amazon.
 *
 * `restorePlanFor` decides WHICH VALUE a seller gets back; `routeKey` decides WHICH ENDPOINT
 * carries it. Between them they are the whole of undo's correctness, and both are pure, so
 * they can be pinned down without a database or a mocked HTTP client.
 *
 * The property under test throughout: an entity with no recorded original is NEVER restored
 * to a guessed value. Skipping it is the correct outcome and is counted as such.
 */
import { describe, it, expect } from 'vitest';
import {
  restorePlanFor,
  routeKey,
  undoUnavailableReason,
  UNDO_SUPPORTED,
} from '../../services/change-history.service.js';
import {
  HISTORY_FEATURES,
  type UndoCandidate,
} from '../../repositories/change-history.repository.js';

const base: UndoCandidate = {
  entity_type: 'keyword',
  entity_id: 'kw-1',
  entity_text: 'jeep soft top',
  campaign_id: 'c-1',
  campaign_name: 'Jeep — SP',
  ad_group_id: 'ag-1',
  match_type: 'EXACT',
  advertising_type: 'SPONSORED_PRODUCTS',
  current_bid: null,
  current_budget: null,
  original_bid: null,
  original_budget: null,
  original_state: null,
};

const c = (over: Partial<UndoCandidate>): UndoCandidate => ({ ...base, ...over });

describe('restorePlanFor', () => {
  it('restores a bid to the recorded original, not to the previous step', () => {
    const plan = restorePlanFor(c({ current_bid: 0.52, original_bid: 0.31 }));
    expect(plan).toMatchObject({ kind: 'bid', noop: false, originalLabel: 0.31 });
  });

  it('refuses to act when no original was ever recorded', () => {
    // The single most important case in this file. An entity automation touched before the
    // baseline table existed has nothing to go back to, and inventing one — the last
    // old_bid, say — would hand the seller a value automation itself had written.
    expect(restorePlanFor(c({ current_bid: 0.52 }))).toBeNull();
    expect(restorePlanFor(c({}))).toBeNull();
  });

  it('marks an entity already at its original as a no-op rather than re-sending it', () => {
    expect(restorePlanFor(c({ current_bid: 0.31, original_bid: 0.31 }))?.noop).toBe(true);
    // Floats arriving from two different code paths are never exactly equal; a sub-cent gap
    // is the same bid as far as Amazon is concerned.
    expect(restorePlanFor(c({ current_bid: 0.3100001, original_bid: 0.31 }))?.noop).toBe(true);
    expect(restorePlanFor(c({ current_bid: 0.32, original_bid: 0.31 }))?.noop).toBe(false);
  });

  it('handles a zero original, which is a value and not an absence', () => {
    const plan = restorePlanFor(c({ current_bid: 5, original_budget: null, original_bid: 0 }));
    expect(plan?.kind).toBe('bid');
    expect(plan?.originalLabel).toBe(0);
  });

  it('falls through bid → budget → state in that order', () => {
    expect(restorePlanFor(c({ original_budget: 20 }))?.kind).toBe('budget');
    expect(restorePlanFor(c({ original_state: 'ENABLED' }))?.kind).toBe('state');
    // A row carrying both takes the bid, because a bid rule is what wrote it.
    expect(restorePlanFor(c({ original_bid: 1, original_budget: 20 }))?.kind).toBe('bid');
  });

  it('never treats a state restore as a no-op', () => {
    // There is no current_state to compare against, so claiming "already correct" would be
    // a guess that skips a real change.
    expect(restorePlanFor(c({ original_state: 'ENABLED' }))?.noop).toBe(false);
  });
});

describe('routeKey', () => {
  it('routes SP keywords and targets to their own bid endpoints', () => {
    expect(routeKey(c({}), 'bid')).toBe('SP_KEYWORD_BID');
    expect(routeKey(c({ entity_type: 'target' }), 'bid')).toBe('SP_TARGET_BID');
  });

  it('treats a targeting-expression match type as a target, whatever the entity type says', () => {
    // Auto-targeting clauses are stored with a keyword id but are rejected by the keywords
    // API. Getting this wrong fails the whole batch they land in.
    expect(routeKey(c({ match_type: 'TARGETING_EXPRESSION_PREDEFINED' }), 'bid')).toBe('SP_TARGET_BID');
    expect(routeKey(c({ match_type: 'targeting_expression' }), 'bid')).toBe('SP_TARGET_BID');
  });

  it('separates Sponsored Brands and Sponsored Display', () => {
    expect(routeKey(c({ advertising_type: 'SPONSORED_BRANDS' }), 'bid')).toBe('SB_KEYWORD_BID');
    expect(routeKey(c({ advertising_type: 'SPONSORED_BRANDS', entity_type: 'target' }), 'bid')).toBe('SB_TARGET_BID');
    // SD has no keyword endpoint at all — everything goes through targets.
    expect(routeKey(c({ advertising_type: 'SPONSORED_DISPLAY' }), 'bid')).toBe('SD_TARGET_BID');
  });

  it('falls back to Sponsored Products when the ad type was never recorded', () => {
    expect(routeKey(c({ advertising_type: null }), 'bid')).toBe('SP_KEYWORD_BID');
  });

  it('sends portfolio budgets somewhere other than campaign budgets', () => {
    // They share a column — the portfolio id is written into campaign_id — so a route that
    // read the shape alone would push a portfolio id at the campaigns endpoint.
    expect(routeKey(c({ entity_type: 'portfolio_budget' }), 'budget')).toBe('PORTFOLIO_BUDGET');
    expect(routeKey(c({ entity_type: 'campaign_budget' }), 'budget')).toBe('SP_CAMPAIGN_BUDGET');
    expect(routeKey(c({ entity_type: 'campaign_budget', advertising_type: 'SPONSORED_BRANDS' }), 'budget'))
      .toBe('SB_CAMPAIGN_BUDGET');
  });

  it('routes state restores by entity kind and ad type', () => {
    expect(routeKey(c({ entity_type: 'campaign_state' }), 'state')).toBe('SP_CAMPAIGN_STATE');
    expect(routeKey(c({ entity_type: 'keyword_state' }), 'state')).toBe('SP_KEYWORD_STATE');
    expect(routeKey(c({ entity_type: 'target_state' }), 'state')).toBe('SP_TARGET_STATE');
    expect(routeKey(c({ entity_type: 'keyword_state', advertising_type: 'SPONSORED_BRANDS' }), 'state'))
      .toBe('SB_KEYWORD_STATE');
    expect(routeKey(c({ entity_type: 'campaign_state', advertising_type: 'SPONSORED_DISPLAY' }), 'state'))
      .toBe('SD_CAMPAIGN_STATE');
  });
});

describe('undoUnavailableReason — the tabs where Undo is not a value restore', () => {
  it('allows bids and day parting', () => {
    expect(undoUnavailableReason('bid')).toBeNull();
    expect(undoUnavailableReason('dayparting')).toBeNull();
  });

  it('refuses harvesting, which creates things rather than replacing values', () => {
    // Without this the tab offers a button that comes back "0 of 340 restorable" — true,
    // and indistinguishable from a bug.
    expect(undoUnavailableReason('harvesting')).toMatch(/nothing to restore/i);
  });

  it('refuses stock rules, which re-enable their own ads once stock recovers', () => {
    expect(undoUnavailableReason('stock')).toMatch(/bring them back/i);
  });

  it('every feature is accounted for', () => {
    // A fifth tab added without a decision here would silently default to "undoable".
    for (const f of HISTORY_FEATURES) {
      expect(typeof UNDO_SUPPORTED[f]).toBe('boolean');
    }
    expect(Object.keys(UNDO_SUPPORTED).sort()).toEqual([...HISTORY_FEATURES].sort());
  });
});

describe('what Undo marks as reverted', () => {
  // The audit trail must not claim an undo Amazon refused. A log row saying "reverted" next
  // to a bid that is still the one automation set is worse than no mark at all: a seller
  // checking later finds two statements and nothing to say which one is true.
  it('only entities that were actually restored are passed through', () => {
    // Expressed as a property of restorePlanFor, which is what decides the three outcomes
    // the undo loop then counts: skipped (no baseline), restored-without-sending (already
    // original), and sent-to-Amazon (everything else).
    const noBaseline = restorePlanFor(c({ current_bid: 0.5 }));
    const alreadyThere = restorePlanFor(c({ current_bid: 0.31, original_bid: 0.31 }));
    const needsSending = restorePlanFor(c({ current_bid: 0.52, original_bid: 0.31 }));

    expect(noBaseline).toBeNull();          // counted as skipped, never marked
    expect(alreadyThere?.noop).toBe(true);  // counted as restored, marked
    expect(needsSending?.noop).toBe(false); // marked only if Amazon accepts it
  });
});
