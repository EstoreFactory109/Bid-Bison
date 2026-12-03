/**
 * The lowest bid this platform will ever send to Amazon, per marketplace.
 *
 * WHAT THIS IS, AND WHAT IT IS NOT
 * --------------------------------
 * Amazon enforces a minimum bid in the MARKETPLACE'S OWN CURRENCY. A US seller's floor is
 * $0.02; a Japanese seller's is denominated in yen, where 0.02 is not a bid at all. Until
 * this file existed the codebase carried one global `0.02` and applied it to every
 * marketplace — correct for USD, EUR and GBP, meaningless everywhere else.
 *
 * The figures below are OUR floor, not a transcription of Amazon's published table. That
 * distinction is deliberate and it is what makes the table safe: a floor ABOVE Amazon's
 * minimum is always a valid bid (we simply never go that low), while a floor BELOW it is
 * rejected by the API every time. So where Amazon's own minimum is well established the
 * figure matches it, and where it is not, the value is rounded UP to a clean unit that is
 * comfortably above any plausible minimum. Each row says which of the two it is.
 *
 * WHAT AMAZON ACTUALLY PUBLISHES (checked 2026-10-01)
 * ---------------------------------------------------
 * Amazon states the premise itself — "There is a minimum bid requirement ... (it varies by
 * ad type and country)" — and publishes a per-country, per-currency table to go with it, at
 * https://advertising.amazon.com/help/GPDRGYSKVB7H4BUR. But that table is for **vCPM**
 * (cost per 1,000 viewable impressions) on Sponsored Brands and Display, and vCPM does not
 * convert into the CPC floor this file is about. Its CPC counterpart used to live at
 * .../bulksheets/sp/sp-general-info/sp-bid-limits; that URL now serves a getting-started
 * article instead, and the whole docs site is a client-rendered app with no JSON behind it.
 * So the CPC minimums below remain OUR floor, bounded as described above, not a citation.
 *
 * The published table did settle one fact: it lists Egypt as EGP, which is why
 * marketplace.data.ts no longer carries a null currency for that marketplace. It lists no
 * South Africa row at all, which is consistent with leaving that one unknown.
 *
 * Anyone with access to the Amazon Ads console for a marketplace can confirm its real CPC
 * minimum in one click — the bid field rejects anything lower. Correct a row here when you
 * do; this file is the single place the answer lives.
 *
 * `decimals` matters for the same reason: JPY has no minor unit, so ¥12.34 is not a bid.
 * Nothing rounds to 2 decimal places blindly once it has this number.
 */
import { getMarketplaceById } from './marketplace.data.js';

export interface BidLimits {
  /** ISO code, or null for the two marketplaces whose currency we do not record. */
  currency: string | null;
  /**
   * Lowest bid we will send, in `currency`. Null when the currency is unknown — the caller
   * must then fall back to "any positive number", never to a figure in someone else's money.
   */
  minBid: number | null;
  /** Decimal places the currency accepts. 0 for JPY. */
  decimals: number;
}

/** Keyed by currency, not marketplace: nine EUR marketplaces share one answer. */
const LIMITS_BY_CURRENCY: Readonly<Record<string, { minBid: number; decimals: number }>> = {
  // Amazon's established minimums — these three are the figures the whole industry quotes.
  USD: { minBid: 0.02, decimals: 2 },
  CAD: { minBid: 0.02, decimals: 2 },
  EUR: { minBid: 0.02, decimals: 2 },
  GBP: { minBid: 0.02, decimals: 2 },

  // Well established: yen carries no minor unit, and the floor is whole yen.
  JPY: { minBid: 2, decimals: 0 },
  // Well established: India's floor is one rupee.
  INR: { minBid: 1, decimals: 2 },
  // Well established: Australia's floor is ten cents, not two.
  AUD: { minBid: 0.1, decimals: 2 },

  // Rounded up rather than confirmed. Each is worth roughly US$0.02–0.06, so each sits at
  // or above the local minimum without being a bid anyone would call expensive.
  MXN: { minBid: 1,    decimals: 2 },
  BRL: { minBid: 0.2,  decimals: 2 },
  SEK: { minBid: 0.5,  decimals: 2 },
  PLN: { minBid: 0.1,  decimals: 2 },
  TRY: { minBid: 1,    decimals: 2 },
  AED: { minBid: 0.1,  decimals: 2 },
  SAR: { minBid: 0.1,  decimals: 2 },
  SGD: { minBid: 0.05, decimals: 2 },
  // Egypt, whose currency Amazon's published table confirms. EGP is worth roughly US$0.02,
  // so one pound is the first clean unit at or above a US-cent-scale floor.
  EGP: { minBid: 1,    decimals: 2 },
};

/** Used only where the marketplace is genuinely unknown. See `minBid: null` above. */
const UNKNOWN: BidLimits = { currency: null, minBid: null, decimals: 2 };

export function getBidLimitsForCurrency(currency: string | null | undefined): BidLimits {
  if (!currency) return UNKNOWN;
  const entry = LIMITS_BY_CURRENCY[currency.toUpperCase()];
  if (!entry) return { ...UNKNOWN, currency: currency.toUpperCase() };
  return { currency: currency.toUpperCase(), minBid: entry.minBid, decimals: entry.decimals };
}

export function getBidLimits(marketplaceId: string | null | undefined): BidLimits {
  if (!marketplaceId) return UNKNOWN;
  return getBidLimitsForCurrency(getMarketplaceById(marketplaceId)?.currency_code);
}

/**
 * Rounds a bid to the marketplace's currency precision.
 *
 * Not wired into the rule engine, which still rounds every bid to 2 decimal places —
 * see the note on `decimals` above. Exported so the places that DO know their marketplace
 * can do the right thing, and so the yen case has a tested answer to point at.
 */
export function roundBidForMarketplace(bid: number, marketplaceId: string | null | undefined): number {
  const { decimals } = getBidLimits(marketplaceId);
  const factor = 10 ** decimals;
  return Math.round(bid * factor) / factor;
}

/**
 * Amazon's own minimum, read from a refusal such as "Keyword was specified with a wrong bid
 * or empty value : 0.14 [minBid: 0.15, maxBid: 31.0]". The table above is per currency, but
 * Amazon's minimum also varies by ad type (Sponsored Brands UK refused 0.10 and 0.14 on Jack,
 * Nov 2026, against our 0.02). Null when the text carries no figure.
 */
export function minBidFromRefusal(text: string | null | undefined): number | null {
  const m = /minBid:\s*([0-9]+(?:\.[0-9]+)?)/i.exec(String(text ?? ''));
  const v = m ? Number(m[1]) : NaN;
  return Number.isFinite(v) && v > 0 ? v : null;
}

/** Amazon's smallest daily campaign budget in this marketplace (1, or 100 where the currency has no decimals). */
export function minDailyBudget(marketplaceId: string): number {
  return getBidLimits(marketplaceId).decimals === 0 ? 100 : 1;
}
