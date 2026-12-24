export interface MarketplaceEntry {
  id: string;
  name: string;
  url: string;
  region: string;
  region_name: string;
  sales_channel: string;
  sellercentral_url: string;
  country_code: string | null;
  currency_code: string | null;
}

export const MARKETPLACE_LIST: MarketplaceEntry[] = [
  { id: 'A2Q3Y263D00KWC', name: 'Brazil',                 url: 'https://sellingpartnerapi-na.amazon.com',  region: 'North America', region_name: 'us-east-1',  sales_channel: 'Amazon.com.br',  sellercentral_url: 'https://sellercentral.amazon.com.br',   country_code: 'BR', currency_code: 'BRL' },
  { id: 'A2EUQ1WTGCTBG2', name: 'Canada',                 url: 'https://sellingpartnerapi-na.amazon.com',  region: 'North America', region_name: 'us-east-1',  sales_channel: 'Amazon.ca',      sellercentral_url: 'https://sellercentral.amazon.com',      country_code: 'CA', currency_code: 'CAD' },
  { id: 'A1AM78C64UM0Y8', name: 'Mexico',                 url: 'https://sellingpartnerapi-na.amazon.com',  region: 'North America', region_name: 'us-east-1',  sales_channel: 'Amazon.com.mx',  sellercentral_url: 'https://sellercentral.amazon.com',      country_code: 'MX', currency_code: 'MXN' },
  { id: 'ATVPDKIKX0DER',  name: 'USA',                    url: 'https://sellingpartnerapi-na.amazon.com',  region: 'North America', region_name: 'us-east-1',  sales_channel: 'Amazon.com',     sellercentral_url: 'https://sellercentral.amazon.com',      country_code: 'US', currency_code: 'USD' },
  { id: 'A2VIGQ35RCS4UG', name: 'United Arab Emirates',   url: 'https://sellingpartnerapi-eu.amazon.com',  region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.ae',      sellercentral_url: 'https://sellercentral.amazon.ae',       country_code: 'AE', currency_code: 'AED' },
  { id: 'A1PA6795UKMFR9', name: 'Germany',                url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.de',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'DE', currency_code: 'EUR' },
  { id: 'A1RKKUPIHCS9HS', name: 'Spain',                  url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.es',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'ES', currency_code: 'EUR' },
  { id: 'A13V1IB3VIYZZH', name: 'France',                 url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.fr',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'FR', currency_code: 'EUR' },
  { id: 'AMEN7PMS3EDWL',  name: 'Belgium',                url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.be',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'BE', currency_code: 'EUR' },
  { id: 'A1F83G8C2ARO7P', name: 'United Kingdom',         url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.uk',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'UK', currency_code: 'GBP' },
  { id: 'A21TJRUUN4KGV',  name: 'India',                  url: 'https://mws.amazonservices.in/',           region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.in',      sellercentral_url: 'https://sellercentral.amazon.in',       country_code: 'IN', currency_code: 'INR' },
  { id: 'APJ6JRA9NG5V4',  name: 'Italy',                  url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.it',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'IT', currency_code: 'EUR' },
  { id: 'A1805IZSGTT6HS', name: 'Netherlands',            url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.nl',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'NL', currency_code: 'EUR' },
  { id: 'A2NODRKZP88ZB9', name: 'Sweden',                 url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.se',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'SE', currency_code: 'SEK' },
  { id: 'AE08WJ6YKNBMC',  name: 'South Africa',           url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.za',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: null, currency_code: null  },
  { id: 'A1C3SOZRARQ6R3', name: 'Poland',                 url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.pl',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'PL', currency_code: 'PLN' },
  { id: 'ARBP9OOSHTCHU',  name: 'Egypt',                  url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.eg',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'EG', currency_code: 'EGP' },
  { id: 'A17E79C6D8DWNP', name: 'Saudi Arabia',           url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.sa',      sellercentral_url: 'https://sellercentral.amazon.co.uk',    country_code: 'SA', currency_code: 'SAR' },
  { id: 'A33AVAJ2PDY3EV', name: 'Turkey',                 url: 'https://mws-eu.amazonservices.com/',       region: 'Europe',        region_name: 'eu-west-1',  sales_channel: 'Amazon.tr',      sellercentral_url: 'https://sellercentral.amazon.com.tr',   country_code: 'TR', currency_code: 'TRY' },
  { id: 'A19VAU5U5O7RUS', name: 'Singapore',              url: 'https://sellingpartnerapi-fe.amazon.com',  region: 'Far East',      region_name: 'us-west-2',  sales_channel: 'Amazon.sg',      sellercentral_url: 'https://sellercentral.amazon.com.sg',   country_code: 'SG', currency_code: 'SGD' },
  { id: 'A39IBJ37TRP1C6', name: 'Australia',              url: 'https://sellingpartnerapi-fe.amazon.com',  region: 'Far East',      region_name: 'us-west-2',  sales_channel: 'Amazon.au',      sellercentral_url: 'https://sellercentral.amazon.com.au',   country_code: 'AU', currency_code: 'AUD' },
  { id: 'A1VC38T7YXB528', name: 'Japan',                  url: 'https://sellingpartnerapi-fe.amazon.com',  region: 'Far East',      region_name: 'us-west-2',  sales_channel: 'Amazon.jp',      sellercentral_url: 'https://sellercentral.amazon.com.jp',   country_code: 'JP', currency_code: 'JPY' },
];

const byId = new Map(MARKETPLACE_LIST.map(m => [m.id, m]));

export function getMarketplaceById(id: string): MarketplaceEntry | undefined {
  return byId.get(id);
}

/** What the rest of the product calls this marketplace; the id itself if it is unknown. */
export function marketplaceNameOf(marketplaceId: string): string {
  return getMarketplaceById(marketplaceId)?.name ?? marketplaceId;
}

export function getChannelName(marketplaceId: string): string | null {
  const m = byId.get(marketplaceId);
  return m?.sales_channel ?? null;
}

export function getMarketplaceNameByChannel(channel: string): string | null {
  const m = MARKETPLACE_LIST.find(x => x.sales_channel === channel);
  return m?.name ?? null;
}

export const SELLING_REGIONS: Record<string, { name: string; url: string }> = {
  'us-east-1': { name: 'North America', url: 'https://sellercentral.amazon.com' },
  'eu-west-1': { name: 'Europe',        url: 'https://sellercentral.amazon.co.uk' },
  'us-west-2': { name: 'Far East',      url: 'https://sellercentral.amazon.com.jp' },
};

export function getMarketplacesByRegion(region: string): Record<string, string> {
  const result: Record<string, string> = {};
  for (const m of MARKETPLACE_LIST) {
    if (m.region_name === region) {
      result[m.id] = m.name;
    }
  }
  return result;
}

export const TIMEZONE_BY_MARKETPLACE: Record<string, string> = {
  'A2EUQ1WTGCTBG2': 'America/Los_Angeles',
  'ATVPDKIKX0DER':  'America/Los_Angeles',
  'A1AM78C64UM0Y8': 'America/Los_Angeles', // same as eStore Factory (SellerQI), so days match across the apps
  'A2Q3Y263D00KWC': 'America/Sao_Paulo',
  'A1RKKUPIHCS9HS': 'Europe/Berlin',
  // Europe/London, not Etc/GMT: Etc/GMT is fixed at UTC+0 all year, so a UK schedule ran an
  // hour off for the whole of BST (late March to late October).
  'A1F83G8C2ARO7P': 'Europe/London',
  'A13V1IB3VIYZZH': 'Europe/Berlin',
  'AMEN7PMS3EDWL':  'Europe/Brussels',
  'A28R8C7NBKEWEA': 'Europe/Dublin', // Ireland (same entry as ts_pipeline's copy)
  'A1805IZSGTT6HS': 'Europe/Berlin',
  'A1PA6795UKMFR9': 'Europe/Berlin',
  'APJ6JRA9NG5V4':  'Europe/Berlin',
  'A2NODRKZP88ZB9': 'Europe/Stockholm',
  'AE08WJ6YKNBMC':  'Africa/Johannesburg',
  'A1C3SOZRARQ6R3': 'Europe/Warsaw',
  'ARBP9OOSHTCHU':  'Africa/Cairo',
  'A33AVAJ2PDY3EV': 'Europe/Istanbul',
  'A17E79C6D8DWNP': 'Asia/Riyadh',
  'A2VIGQ35RCS4UG': 'Asia/Dubai',
  'A21TJRUUN4KGV':  'Asia/Kolkata',
  'A19VAU5U5O7RUS': 'Asia/Singapore',
  'A39IBJ37TRP1C6': 'Australia/Sydney',
  'A1VC38T7YXB528': 'Asia/Tokyo',
};

export const CURRENCY_SYMBOLS: Record<string, string> = {
  USD: '$',
  CAD: 'CA$',
  MXN: '$',
  BRL: 'R$',
  GBP: '£',
  EUR: '€',
  SEK: 'kr',
  PLN: 'zł',
  TRY: '₺',
  AED: 'د.إ',
  SAR: '﷼',
  SGD: 'S$',
  AUD: 'A$',
  JPY: '¥',
  INR: '₹',
  // "E£" rather than a bare "£", which every UI would render identically to sterling.
  EGP: 'E£',
};

/**
 * The currency symbol for a marketplace, for text a seller reads.
 *
 * Every rule log, harvest log and day-parting remark used to be built with a hardcoded "$",
 * so a UK account read "Bid INCREASE 15%: $0.45 → $0.52" about pounds, and a Japanese one
 * about yen. The figure was right and the symbol was someone else's money.
 *
 * Falls back to the ISO code with a space ("SEK 4.50") rather than to a dollar sign: an
 * unfamiliar code is a question, a wrong symbol is a wrong answer.
 */
export function currencySymbolFor(marketplaceId: string | null | undefined): string {
  const code = getMarketplaceById(String(marketplaceId ?? ''))?.currency_code;
  if (!code) return '';
  return CURRENCY_SYMBOLS[code] ?? `${code} `;
}

export function getCurrencyByMarketplaces(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const m of MARKETPLACE_LIST) {
    if (m.currency_code && CURRENCY_SYMBOLS[m.currency_code]) {
      result[m.id] = CURRENCY_SYMBOLS[m.currency_code];
    }
  }
  return result;
}
