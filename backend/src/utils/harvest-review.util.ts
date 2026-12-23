/**
 * The harvesting review sheet: search terms that sell, whether a keyword for them exists, and
 * what to do. Every rule is a threshold on a stored figure, no AI. Pure, for the tests.
 */
import { isAsinTerm } from './ngram.util.js';
import { round2 } from './number.util.js';

/** A term needs at least this many orders in the period to be a candidate. */
export const HARVEST_MIN_ORDERS = 2;
/** At most this many terms go in the sheet (best sellers first). */
export const HARVEST_MAX_ROWS = 300;

export type HarvestAction = 'add' | 'add_watch' | 'already_targeted' | 'check_first';

export interface HarvestInput {
  term: string;
  spend: number;
  sales: number;
  orders: number;
  clicks: number;
  /** TermTargeting.status; null = not checked. */
  targeting: 'already_targeted' | 'not_found' | 'unknown' | null;
}

export interface HarvestSuggestion {
  action: HarvestAction;
  /** Short words for the sheet. */
  action_text: string;
  match_type: 'EXACT' | 'PRODUCT_TARGET' | null;
  /** The term's own average cost per click in the period (the bid still has to respect the account max bid). */
  bid: number | null;
  acos: number | null;
  cvr: number | null;
}

const acosOf = (spend: number, sales: number): number | null => (sales > 0 ? round2((spend / sales) * 100) : null);

/**
 * What to do with one converting term. Already targeted = nothing to add. Not proven either way
 * (the keyword list is missing or old) = check first, never "add". Not found: add when its ACoS
 * is at or under the account's, add and watch when it is above.
 */
export function suggestHarvest(t: HarvestInput, accountAcos: number | null): HarvestSuggestion {
  const acos = acosOf(t.spend, t.sales);
  const cvr = t.clicks > 0 ? round2((t.orders / t.clicks) * 100) : null;
  const bid = t.clicks > 0 && t.spend > 0 ? round2(t.spend / t.clicks) : null;
  const asin = isAsinTerm(t.term);
  const match = asin ? 'PRODUCT_TARGET' as const : 'EXACT' as const;
  if (t.targeting === 'already_targeted') return { action: 'already_targeted', action_text: 'Already targeted, nothing to add', match_type: null, bid: null, acos, cvr };
  if (t.targeting !== 'not_found') return { action: 'check_first', action_text: 'Check first: the keyword list could not prove it is missing', match_type: null, bid: null, acos, cvr };
  const over = acos != null && accountAcos != null && acos > accountAcos;
  return over
    ? { action: 'add_watch', action_text: 'Add and watch: ACoS is above the account average', match_type: match, bid, acos, cvr }
    : { action: 'add', action_text: 'Add', match_type: match, bid, acos, cvr };
}
