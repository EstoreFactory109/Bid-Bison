const CACHE = new Map<string, { data: any; expiry: number }>();
const TTL_MS = 5 * 60 * 1000; // 5 minutes

export const getCached = (key: string): any | null => {
  const entry = CACHE.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiry) { CACHE.delete(key); return null; }
  return entry.data;
};

export const setCached = (key: string, data: any): void => {
  CACHE.set(key, { data, expiry: Date.now() + TTL_MS });
};

export const clearCacheByPrefix = (prefix: string): void => {
  for (const key of CACHE.keys()) {
    if (key.startsWith(prefix)) CACHE.delete(key);
  }
};
