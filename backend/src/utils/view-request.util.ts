/**
 * Viewing is free; making changes needs a card (Dec 2026).
 *
 * A seller with no live, card-backed plan may still open every page and read their data. What
 * needs a card is anything that changes the account on Amazon (bids, budgets, states, new
 * campaigns, keywords, negatives, undo) or sets up / runs automation (Autopilot, AI strategies,
 * Rule Book, Stock Rules, day-parting, harvesting) and B Mate's change cards.
 *
 * `isViewRequest` says which requests behind the subscription gate only read: every GET, plus the
 * POST / PUT routes below that look things up (suggestions, previews, product checks, syncs that
 * read from Amazon into our copy) or change nothing on Amazon. Everything else is a change. A new
 * read-only POST must be added here, or a seller with no card is asked for one to use it. Pure.
 */

const READ_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

const VIEW_ROUTES: Array<[method: string, path: RegExp]> = [
  // Lists and lookups sent as POST.
  ['POST', /^\/advertising\/get-all-portfolios$/],
  ['POST', /^\/advertising\/new-campaign-creation\/(keyword-targeting-suggestions|product-targeting-suggestions|category-targeting-suggestions|ad-group-list|check-product-by-asin|negative-targeting-brand-suggestions|check-product-targeting-by-asin|targeting-categories-list|update-campaign-filter)$/],
  ['POST', /^\/advertising\/(check-product-by-file|bid-suggestions|get-negative-targeting-brand-suggestions|get-product-targeting-suggestions|get-categories-targeting-suggestions|check-product-targeting-by-asin|check-product-by-asin|get-ad-group-list)$/],
  ['POST', /^\/advertising\/keyword-targeting\/search-term$/],
  ['POST', /^\/rule-management\/budget\/get-recommended-events$/],
  ['POST', /^\/day-parting\/get-keyword-list$/],
  ['POST', /^\/ai\/(recommendations|recommendations\/explain|simulate)$/],
  // Read from Amazon into our copy; nothing changes on Amazon.
  ['POST', /^\/advertising\/(campaigns|orders)\/sync$/],
  ['POST', /^\/advertising\/keyword-targeting\/(negative-keywords\/sync|sync-bids)$/],
  ['POST', /^\/advertising\/sync-product-images$/],
  ['POST', /^\/targeting\/sync$/],
  ['POST', /^\/autopilot\/history\/rebuild$/],
  // Previews compute what a strategy would do; nothing is sent.
  ['POST', /^\/rule-presets\/[^/]+\/preview$/],
  // Bid Bison-only settings that change nothing on Amazon.
  ['PUT', /^\/recommendation-alerts\/update-unread-notification$/],
  ['PUT', /^\/ai-activity\/locks$/],
  ['PUT', /^\/profit\/costs$/],
  // B Mate: asking is free; confirming one of its change cards is not.
  ['POST', /^\/bmate\/(chat|chat\/stream|tasks)$/],
  ['POST', /^\/bmate\/actions\/[^/]+\/cancel$/],
  ['PUT', /^\/bmate\/settings$/],
  ['DELETE', /^\/bmate\/conversations\/[^/]+$/],
];

/** True when the request only reads, so a seller with no card may make it. */
export function isViewRequest(method: string, originalUrl: string): boolean {
  const m = String(method ?? '').toUpperCase();
  if (READ_METHODS.has(m)) return true;
  // The API path without the /api/v1 prefix, the query string or a trailing slash.
  const path = (String(originalUrl ?? '').split('?')[0] ?? '').replace(/^\/api\/v1(?=\/)/, '').replace(/\/+$/, '') || '/';
  return VIEW_ROUTES.some(([rm, re]) => rm === m && re.test(path));
}
