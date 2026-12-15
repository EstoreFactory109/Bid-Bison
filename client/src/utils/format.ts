import dayjs from "dayjs";

/**
 * Shared display formatters. Each one reproduces, character for character, the local
 * helper it replaced; helpers that round or separate differently were left where they are.
 */

/** "1234567" -> "1,234,567". Falsy input (0, "", null) is returned unchanged. */
export const numberWithCommas = (x) => {
  if (!x) return x;
  return x.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
};

/**
 * Currency sign + amount in the browser's locale: up to 2 decimals under 100, whole
 * numbers from 100 up ("$12.5", "$1,234").
 */
export const formatMoney = (n: number, currency: string): string =>
  `${currency}${n.toLocaleString(undefined, { maximumFractionDigits: n < 100 ? 2 : 0 })}`;

/**
 * Currency sign + amount, always two decimals and thousands separators, no space
 * ("£35.00", "$1,234.50", "-$3.10").
 */
export const formatMoneyCents = (n: number, currency: string): string => {
  const v = Number.isFinite(n) ? n : 0;
  const body = Math.abs(v).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return `${Math.round(v * 100) < 0 ? "-" : ""}${currency}${body}`;
};

const AD_TYPE_LABELS: Record<string, string> = {
  SPONSORED_PRODUCTS: "Sponsored Products",
  SP: "Sponsored Products",
  SPONSORED_BRANDS: "Sponsored Brands",
  SB: "Sponsored Brands",
  SPONSORED_DISPLAY: "Sponsored Display",
  SD: "Sponsored Display",
  SPONSORED_TV: "Sponsored TV",
  ST: "Sponsored TV",
  TV: "Sponsored TV",
};

/** "SPONSORED_PRODUCTS" / "sp" -> "Sponsored Products"; unknown values come back as given. */
export const adTypeLabel = (value: unknown): string => {
  const raw = String(value ?? "").trim();
  return AD_TYPE_LABELS[raw.toUpperCase()] ?? raw;
};

/** "DAILY" / "daily" / "lifetime" -> "Daily" / "Lifetime" (one spelling whatever Amazon sent). */
export const capitalizeWord = (value: unknown): string => {
  const raw = String(value ?? "").trim().toLowerCase();
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : "";
};

/**
 * A search term (or target text) as a seller reads it: an ASIN in capitals ("b0h8st9hgx" ->
 * "B0H8ST9HGX", how Amazon prints ASINs everywhere else), any other term exactly as given.
 * Display only: filters and requests keep the stored text.
 */
export const displaySearchTerm = (value: unknown): string => {
  const raw = String(value ?? "");
  return /^\s*b0[a-z0-9]{8}\s*$/i.test(raw) ? raw.trim().toUpperCase() : raw;
};

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * A stored calendar day ("2026-07-29T00:00:00.000Z", "2026-07-29", "20260729") in the app's
 * date format ("Jul 29, 2026", config `DateFormat`). The day is read from the text itself, so
 * a UTC midnight never moves to the day before in a timezone west of UTC. Anything else is
 * returned as given; empty gives "".
 */
export const formatDay = (value: unknown): string => {
  if (value == null || value === "") return "";
  const text = String(value);
  const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(text);
  if (!m) return text;
  const month = MONTHS[Number(m[2]) - 1];
  if (!month) return text;
  return `${month} ${m[3]}, ${m[1]}`;
};

/** A moment (ISO text or ms) in local time, "Dec 14, 2026 9:05 AM"; empty or invalid gives "". */
export const formatDateTime = (value: unknown): string => {
  if (value == null || value === "") return "";
  const d = dayjs(value as string | number);
  return d.isValid() ? d.format("MMM D, YYYY h:mm A") : "";
};

/**
 * A snapshot sales figure ("Sales (30d)" columns): whole units in the row's ISO currency
 * ("$1,234", "£980"), "-" when there is no snapshot (no Amazon connection yet).
 */
export const formatSales30d = (row: { sales_30d?: unknown; sales_30d_currency?: unknown } | null | undefined): string => {
  if (row?.sales_30d == null) return "-";
  const amount = Number(row.sales_30d);
  if (!Number.isFinite(amount)) return "-";
  try {
    return new Intl.NumberFormat(undefined, {
      style: "currency",
      currency: String(row.sales_30d_currency || "USD"),
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return Math.round(amount).toLocaleString();
  }
};
