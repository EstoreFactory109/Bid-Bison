import { getAttributionWindow } from "../core/attribution/attributionWindow";

const CACHE = new Map<string, { data: any; expiry: number }>();
const TTL_MS = 5 * 60 * 1000; // 5 minutes

/**
 * Every entry is stored under the caller's key PLUS the current Sponsored Products
 * attribution window. Callers build keys from their own filters, which do not include
 * the window (the request interceptor adds it), so without this a page switched from
 * 7-day to 14-day would be served the 7-day response it cached a moment ago. A suffix
 * rather than a prefix keeps clearCacheByPrefix working on the callers' own prefixes.
 */
const scoped = (key: string): string => `${key}|attr:${getAttributionWindow()}`;

export const getCached = (key: string): any | null => {
  const k = scoped(key);
  const entry = CACHE.get(k);
  if (!entry) return null;
  if (Date.now() > entry.expiry) { CACHE.delete(k); return null; }
  return entry.data;
};

export const setCached = (key: string, data: any): void => {
  CACHE.set(scoped(key), { data, expiry: Date.now() + TTL_MS });
};

export const clearCacheByPrefix = (prefix: string): void => {
  for (const key of CACHE.keys()) {
    if (key.startsWith(prefix)) CACHE.delete(key);
  }
};
