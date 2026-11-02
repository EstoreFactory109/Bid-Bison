/**
 * Google Keyword Planner figures for keyword research, behind a shared cache: Google's search
 * volume does not depend on the seller, so every account reads the same main-DB rows
 * (`keyword_volume_cache`, one per keyword, country and language) and Google is asked only
 * for keywords missing or older than CACHE_DAYS. Never throws: with Google off or failing,
 * keyword research goes on with Amazon data alone and says so.
 */
import type { RowDataPacket } from 'mysql2/promise';
import { pool } from '../config/db.js';
import { googleKeywordPlanner, type GoogleKeywordPlannerClient } from '../lib/google-keyword-planner.client.js';
import {
  isGoogleKeyword, MAX_METRIC_KEYWORDS, readHistorical, readIdeas, targetFor, type GoogleMetrics,
} from '../utils/google-keywords.util.js';
import { normalizeKeyword } from '../utils/keyword-research.util.js';
import { logger } from '../utils/logger.js';

export const CACHE_DAYS = 30;
const IDEAS_CACHE_MS = 24 * 3600 * 1000;
const IDEAS_CACHE_MAX = 300;

export type GoogleStatus = 'not_connected' | 'not_available_here' | 'unavailable' | 'ok';

const nowSec = () => Math.floor(Date.now() / 1000);
const ideasCache = new Map<string, { at: number; value: Array<{ keyword: string } & GoogleMetrics> }>();

async function readCache(geo: number, lang: number, keys: string[]): Promise<Map<string, GoogleMetrics>> {
  const out = new Map<string, GoogleMetrics>();
  const since = nowSec() - CACHE_DAYS * 86_400;
  for (let i = 0; i < keys.length; i += 1000) {
    const part = keys.slice(i, i + 1000);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT keyword, volume, trend_pct, competition FROM keyword_volume_cache
        WHERE geo = ? AND lang = ? AND fetched_at >= ? AND keyword IN (${part.map(() => '?').join(',')})`,
      [geo, lang, since, ...part],
    );
    for (const r of rows as RowDataPacket[]) {
      out.set(String(r['keyword']), {
        volume: r['volume'] == null ? null : Number(r['volume']),
        trend_pct: r['trend_pct'] == null ? null : Number(r['trend_pct']),
        competition: (r['competition'] as string | null) ?? null,
      });
    }
  }
  return out;
}

async function writeCache(geo: number, lang: number, rows: Map<string, GoogleMetrics>): Promise<void> {
  const list = [...rows].filter(([k]) => k.length <= 191);
  const at = nowSec();
  for (let i = 0; i < list.length; i += 500) {
    const part = list.slice(i, i + 500);
    await pool.query(
      `INSERT INTO keyword_volume_cache (keyword, geo, lang, volume, trend_pct, competition, fetched_at)
       VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?, ?)').join(', ')}
       ON DUPLICATE KEY UPDATE volume = VALUES(volume), trend_pct = VALUES(trend_pct), competition = VALUES(competition), fetched_at = VALUES(fetched_at)`,
      part.flatMap(([k, m]) => [k, geo, lang, m.volume, m.trend_pct, m.competition, at]),
    );
  }
}

export function createGoogleKeywordService(client: GoogleKeywordPlannerClient = googleKeywordPlanner) {
  return {
    status(marketplaceId: string): GoogleStatus {
      if (!client.isConfigured()) return 'not_connected';
      return targetFor(marketplaceId) ? 'ok' : 'not_available_here';
    },

    /**
     * Search volume and trend for keywords (normalised), from the cache or Google. `status` is
     * 'unavailable' when Google failed (the figures found in the cache are still returned).
     */
    async volumes(marketplaceId: string, keywords: string[]): Promise<{ status: GoogleStatus; metrics: Map<string, GoogleMetrics> }> {
      const status = this.status(marketplaceId);
      const t = targetFor(marketplaceId);
      if (status !== 'ok' || !t) return { status, metrics: new Map() };
      const keys = [...new Set(keywords.map(normalizeKeyword).filter(isGoogleKeyword))];
      if (!keys.length) return { status, metrics: new Map() };
      let metrics = new Map<string, GoogleMetrics>();
      try {
        metrics = await readCache(t.geo, t.lang, keys);
      } catch (err) {
        logger.warn(`google-keywords: cache read failed: ${(err as Error).message}`);
      }
      const missing = keys.filter((k) => !metrics.has(k));
      if (!missing.length) return { status, metrics };
      try {
        const fetched = new Map<string, GoogleMetrics>();
        for (let i = 0; i < missing.length; i += MAX_METRIC_KEYWORDS) {
          const part = missing.slice(i, i + MAX_METRIC_KEYWORDS);
          const got = readHistorical(await client.historicalMetrics(part, t.geo, t.lang), normalizeKeyword);
          // A keyword Google gave no figure for is remembered as "no figure", not asked again daily.
          for (const k of part) fetched.set(k, got.get(k) ?? { volume: null, trend_pct: null, competition: null });
        }
        await writeCache(t.geo, t.lang, fetched).catch((err) => logger.warn(`google-keywords: cache write failed: ${(err as Error).message}`));
        for (const [k, m] of fetched) metrics.set(k, m);
        logger.info(`google-keywords: ${marketplaceId} volumes asked=${missing.length} cached=${keys.length - missing.length}`);
        return { status, metrics };
      } catch (err) {
        logger.warn(`google-keywords: volumes failed for ${marketplaceId}: ${(err as Error).message}`);
        return { status: 'unavailable', metrics };
      }
    },

    /** New keyword ideas from seeds, most searched first (their volumes are cached too). */
    async ideas(marketplaceId: string, seeds: string[], max = 300): Promise<{ status: GoogleStatus; ideas: Array<{ keyword: string } & GoogleMetrics> }> {
      const status = this.status(marketplaceId);
      const t = targetFor(marketplaceId);
      const clean = [...new Set(seeds.map(normalizeKeyword).filter(isGoogleKeyword))].slice(0, 20);
      if (status !== 'ok' || !t || !clean.length) return { status, ideas: [] };
      const key = `${t.geo}|${t.lang}|${[...clean].sort().join('|')}`;
      const hit = ideasCache.get(key);
      if (hit && Date.now() - hit.at < IDEAS_CACHE_MS) return { status, ideas: hit.value.slice(0, max) };
      try {
        const ideas = readIdeas(await client.keywordIdeas(clean, t.geo, t.lang, Math.min(Math.max(max, 50), 1000)), normalizeKeyword)
          .filter((i) => isGoogleKeyword(i.keyword));
        await writeCache(t.geo, t.lang, new Map(ideas.map((i) => [i.keyword, { volume: i.volume, trend_pct: i.trend_pct, competition: i.competition }])))
          .catch((err) => logger.warn(`google-keywords: cache write failed: ${(err as Error).message}`));
        if (ideasCache.size >= IDEAS_CACHE_MAX) ideasCache.delete(ideasCache.keys().next().value as string);
        ideasCache.set(key, { at: Date.now(), value: ideas });
        return { status, ideas: ideas.slice(0, max) };
      } catch (err) {
        logger.warn(`google-keywords: ideas failed for ${marketplaceId}: ${(err as Error).message}`);
        return { status: 'unavailable', ideas: [] };
      }
    },
  };
}

export const googleKeywordService = createGoogleKeywordService();
