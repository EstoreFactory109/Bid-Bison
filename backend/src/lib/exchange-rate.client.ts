import { redisConnection } from '../queues/redis.js';
import { logger } from '../utils/logger.js';

// Free, no API key required (open.er-api.com is the keyless tier of exchangerate-api.com's
// same data). Response shape differs from the keyed v6 endpoint: `rates`, not
// `conversion_rates`.
const API_URL = 'https://open.er-api.com/v6/latest/USD';
const REDIS_CACHE_KEY = 'exchange_rates:usd';
const REDIS_CACHE_TTL_SECONDS = 86_400; // 24h — matches "refresh daily" without a dedicated cron
const FETCH_TIMEOUT_MS = 8_000;

interface ExchangeRateApiResponse {
  result?: string;
  rates?: Record<string, number>;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Exchange rate API timed out after ${ms}ms`)), ms),
    ),
  ]);
}

/** Live fetch. Returns null (never throws) on network error, timeout, or an unexpected
 * response shape — every failure mode routes to the same fallback path. */
async function fetchLiveRates(): Promise<Record<string, number> | null> {
  try {
    const res = await withTimeout(fetch(API_URL), FETCH_TIMEOUT_MS);
    if (!res.ok) {
      logger.warn(`exchange-rate: live fetch failed with status ${res.status}`);
      return null;
    }
    const body = (await res.json()) as ExchangeRateApiResponse;
    if (body.result !== 'success' || !body.rates) {
      logger.warn('exchange-rate: live fetch returned an unexpected response shape', {
        result: body.result, hasRates: Boolean(body.rates),
      });
      return null;
    }
    const count = Object.keys(body.rates).length;
    // A real response from this API always carries 150+ currencies — a suspiciously small
    // count (API degraded, partial response) is worth flagging even though the shape checked
    // out, without treating it as an outright failure.
    if (count < 20) {
      logger.warn(`exchange-rate: live fetch returned only ${count} currencies — using it, but this looks degraded`);
    } else {
      logger.info(`exchange-rate: live fetch succeeded — ${count} currencies`);
    }
    return body.rates;
  } catch (err) {
    logger.warn(`exchange-rate: live fetch failed — ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

async function readCachedRates(): Promise<Record<string, number> | null> {
  try {
    const raw = await redisConnection.get(REDIS_CACHE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Record<string, number>;
  } catch (err) {
    logger.warn(`exchange-rate: failed to read Redis cache — ${err instanceof Error ? err.message : String(err)}`);
    return null;
  }
}

/** Best-effort, non-blocking — a Redis hiccup here must never affect the broadcast that
 * already has its live rates in hand. */
function cacheRates(rates: Record<string, number>): void {
  redisConnection
    .set(REDIS_CACHE_KEY, JSON.stringify(rates), 'EX', REDIS_CACHE_TTL_SECONDS)
    .then(() => logger.info(`exchange-rate: cached ${Object.keys(rates).length} rates in Redis (TTL ${REDIS_CACHE_TTL_SECONDS}s)`))
    .catch((err: unknown) =>
      logger.warn(`exchange-rate: failed to cache rates in Redis — ${err instanceof Error ? err.message : String(err)}`),
    );
}

/**
 * Resolves USD-based exchange rates for agency-broadcast bid conversion, three tiers deep:
 *
 * 1. Live fetch from open.er-api.com for this call, right now — free, no API key.
 * 2. The last successfully fetched rates, cached in Redis for 24h — used when the live call
 *    fails (network error, timeout, bad response). Redis's own TTL is what makes a long-dead
 *    key expire rather than requiring separate staleness bookkeeping.
 * 3. `fallback` — the caller's hardcoded last-resort table, used only when neither of the
 *    above produced anything (e.g. the very first call, before Redis has ever been populated).
 *
 * Never throws — always resolves to a usable rates map. Called once per broadcast/apply
 * operation (not per client or per marketplace) — callers thread the result through their
 * own loop instead of calling this repeatedly.
 */
export async function getExchangeRates(fallback: Record<string, number>): Promise<Record<string, number>> {
  const live = await fetchLiveRates();
  if (live) {
    cacheRates(live);
    return live;
  }

  const cached = await readCachedRates();
  if (cached) {
    logger.info(`exchange-rate: live fetch unavailable — using ${Object.keys(cached).length} Redis-cached rates`);
    return cached;
  }

  logger.warn(`exchange-rate: no live or cached rates available — using ${Object.keys(fallback).length}-currency hardcoded fallback table`);
  return fallback;
}
