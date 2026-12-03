/**
 * "All clients" overview of an agency (Aakaar list #95): every client and marketplace in one read,
 * ad spend, sales and ACoS against the earlier period, and what needs attention. Read only;
 * a client or marketplace that cannot be read is listed with a note and never stops the rest.
 * Cached for 10 minutes per agency and period (the reads scan report tables).
 */
import type { RowDataPacket } from 'mysql2/promise';
import { pool as mainPool } from '../config/db.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { getExchangeRates } from '../lib/exchange-rate.client.js';
import { logger } from '../utils/logger.js';
import { mapWithConcurrency } from '../utils/concurrency.util.js';
import { TtlCache, noteIncomplete } from '../utils/memory-cache.util.js';
import { NEWEST_REPORT_DAY_SQL } from '../utils/report-day-sql.util.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { addDays, todayYmd } from '../utils/time.util.js';
import { round2 } from '../utils/number.util.js';
import { acosPct, type AuditKpi } from '../utils/ppc-audit.util.js';
import { priorPeriod } from '../utils/period-compare.util.js';
import { attentionOf, toUsd, type Attention } from '../utils/agency-overview.util.js';
import { adTotals } from './autopilot-insights.service.js';
import { agencyBroadcastService, USD_EXCHANGE_RATES } from './agency-broadcast.service.js';

/** Clients read at once: each opens its own tenant pool and runs several report queries. */
const OVERVIEW_CONCURRENCY = 6;
const CACHE_MS = 10 * 60 * 1000;
/**
 * How long a request waits for the overview before answering `{ pending: true }`; the build
 * goes on and the page asks again. It reads every client's reports: 38 clients took minutes
 * (cold report tables), longer than a request should hang.
 */
const BUILD_WAIT_MS = 8_000;
/** A finished overview served to the polls even when it is not cached (a client failed). */
const RECENT_MS = 3 * 60 * 1000;
export const OVERVIEW_MAX_DAYS = 90;

export interface MarketRow {
  marketplace_id: string;
  marketplace: string;
  currency: string;
  now: AuditKpi & { acos: number | null };
  prior: AuditKpi & { acos: number | null };
  newest_report_day: string | null;
  attention: Attention[];
  /** Set when this marketplace could not be read. */
  error?: string;
}

export interface ClientRow {
  client_id: number;
  name: string;
  email: string;
  autopilot_status: string | null;
  markets: MarketRow[];
  attention_count: number;
  /** Set when the client's database could not be read at all. */
  error?: string;
}

export interface AgencyOverview {
  period: { from: string; to: string };
  prior_period: { from: string; to: string };
  /** Every client and marketplace converted to USD at today's rates. */
  totals_usd: { now: AuditKpi & { acos: number | null }; prior: AuditKpi & { acos: number | null } };
  clients_total: number;
  clients_needing_attention: number;
  clients: ClientRow[];
  generated_at: string;
}

const cache = new TtlCache<AgencyOverview>({ ttlMs: CACHE_MS, maxEntries: 200 });
const recent = new Map<string, { at: number; data: AgencyOverview }>();
const building = new Map<string, Promise<AgencyOverview>>();

export type AgencyOverviewAnswer = AgencyOverview | { pending: true };

const withAcos = (k: AuditKpi) => ({ ...k, spend: round2(k.spend), sales: round2(k.sales), acos: acosPct(k) });
const zero = (): AuditKpi => ({ spend: 0, sales: 0, orders: 0 });

async function readMarket(dbName: string, marketplaceId: string, per: { from: string; to: string }, prior: { from: string; to: string }, today: string): Promise<MarketRow> {
  const entry = getMarketplaceById(marketplaceId);
  const base = { marketplace_id: marketplaceId, marketplace: entry?.name ?? marketplaceId, currency: entry?.currency_code ?? 'USD' };
  try {
    const pool = getTenantPool(dbName);
    const [now, before, newest, conn] = await Promise.all([
      adTotals(dbName, marketplaceId, per.from, per.to),
      adTotals(dbName, marketplaceId, prior.from, prior.to),
      pool.query<RowDataPacket[]>(NEWEST_REPORT_DAY_SQL, [marketplaceId, marketplaceId, marketplaceId]),
      pool.query<RowDataPacket[]>(
        `SELECT 1 AS flagged FROM user_credentials
          WHERE credential_type = 'Advertising-API' AND marketplace_id = ? AND deleted_at IS NULL AND reconnect_required_at IS NOT NULL LIMIT 1`,
        [marketplaceId]),
    ]);
    const d = String((newest[0] as RowDataPacket[])[0]?.['d'] ?? '');
    const newestDay = /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null;
    const reconnectRequired = (conn[0] as RowDataPacket[]).length > 0;
    return {
      ...base, now: withAcos(now), prior: withAcos(before), newest_report_day: newestDay,
      attention: attentionOf({ marketplaceName: base.marketplace, now, prior: before, newestReportDay: newestDay, today, reconnectRequired }),
    };
  } catch (err) {
    logger.warn(`agency-overview: ${dbName} ${marketplaceId} failed: ${(err as Error).message}`);
    noteIncomplete();
    return { ...base, now: withAcos(zero()), prior: withAcos(zero()), newest_report_day: null, attention: [], error: 'could not be read' };
  }
}

export const agencyOverviewService = {
  /**
   * Last `days` days ending yesterday against the same number of days before. Answers
   * `{ pending: true }` when the build takes longer than BUILD_WAIT_MS; it carries on, and the
   * next request gets it (or joins the same build).
   */
  async overview(agencyId: string, days: number): Promise<AgencyOverviewAnswer> {
    await agencyBroadcastService.assertAgency(agencyId);
    const n = Math.min(OVERVIEW_MAX_DAYS, Math.max(1, Math.floor(days) || 30));
    const key = `${agencyId}:${n}`;
    const done = recent.get(key);
    if (done && Date.now() - done.at < RECENT_MS) return done.data;
    let p = building.get(key);
    if (!p) {
      p = this.build(agencyId, n).then((data) => { recent.set(key, { at: Date.now(), data }); return data; })
        .finally(() => building.delete(key));
      building.set(key, p);
      // A failure after the request stopped waiting is logged; the next request starts again.
      p.catch((err: Error) => logger.warn(`agency-overview: build failed agency=${agencyId}: ${err.message}`));
    }
    let timer: NodeJS.Timeout | undefined;
    const waited = await Promise.race([
      p.then((data) => ({ data })),
      new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), BUILD_WAIT_MS); }),
    ]).finally(() => clearTimeout(timer));
    return waited ? waited.data : { pending: true };
  },

  /** The overview itself (cached 10 minutes when every client was read). */
  build(agencyId: string, n: number): Promise<AgencyOverview> {
    return cache.getOrLoad(`${agencyId}:${n}`, async () => {
      const today = todayYmd();
      const to = addDays(today, -1);
      const per = { from: addDays(to, -(n - 1)), to };
      const prior = priorPeriod(per);

      const clients = await agencyBroadcastService.getClients(agencyId);
      const [rates, statusRows] = await Promise.all([
        getExchangeRates(USD_EXCHANGE_RATES),
        clients.length
          ? mainPool.query<RowDataPacket[]>('SELECT id, autopilot_status FROM users WHERE id IN (?)', [clients.map((c) => c.id)]).then((r) => r[0])
          : Promise.resolve([] as RowDataPacket[]),
      ]);
      const status = new Map(statusRows.map((r) => [Number(r['id']), (r['autopilot_status'] as string | null) ?? null]));

      const rows = await mapWithConcurrency(clients, OVERVIEW_CONCURRENCY, async (c): Promise<ClientRow> => {
        const head = { client_id: c.id, name: c.name, email: c.email, autopilot_status: status.get(c.id) ?? null };
        try {
          const ids = (await agencyBroadcastService.getClientMarketplaceIds(c.db_name)).filter((id) => getMarketplaceById(id));
          const markets = await Promise.all([...new Set(ids)].map((id) => readMarket(c.db_name, id, per, prior, today)));
          markets.sort((a, b) => b.now.spend - a.now.spend);
          return { ...head, markets, attention_count: markets.reduce((t, m) => t + m.attention.length, 0) };
        } catch (err) {
          logger.warn(`agency-overview: client ${c.id} failed: ${(err as Error).message}`);
          noteIncomplete();
          return { ...head, markets: [], attention_count: 0, error: 'could not be read' };
        }
      });

      const sum = (pick: (m: MarketRow) => AuditKpi): AuditKpi => rows.flatMap((r) => r.markets).reduce((t, m) => {
        const k = pick(m);
        return { spend: t.spend + toUsd(k.spend, m.currency, rates), sales: t.sales + toUsd(k.sales, m.currency, rates), orders: t.orders + k.orders };
      }, zero());

      // Needs-attention clients first, then by spend.
      rows.sort((a, b) => (b.attention_count > 0 ? 1 : 0) - (a.attention_count > 0 ? 1 : 0)
        || b.markets.reduce((t, m) => t + toUsd(m.now.spend, m.currency, rates), 0) - a.markets.reduce((t, m) => t + toUsd(m.now.spend, m.currency, rates), 0));

      return {
        period: per, prior_period: prior,
        totals_usd: { now: withAcos(sum((m) => m.now)), prior: withAcos(sum((m) => m.prior)) },
        clients_total: rows.length, clients_needing_attention: rows.filter((r) => r.attention_count > 0).length,
        clients: rows, generated_at: new Date().toISOString(),
      };
    });
  },
};
