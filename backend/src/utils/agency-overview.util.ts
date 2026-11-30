/**
 * The "All clients" overview of an agency (Aakaar list #95): which clients and marketplaces need
 * attention, from plain thresholds on figures already stored. Pure, for the tests.
 */
import { ACOS_WORSE_PCT, acosPct, type AuditKpi } from './ppc-audit.util.js';
import { DATA_STALE_DAYS } from './ai-check.util.js';

export type AttentionKind = 'reconnect' | 'no_data' | 'stale_data' | 'acos_worse' | 'spend_dropped' | 'spend_none';

export interface Attention { kind: AttentionKind; severity: 'high' | 'medium'; text: string }

/** Spend fell by this much (%) against the earlier period of the same length. */
export const SPEND_DROP_PCT = 50;
/** An earlier-period spend below this share of a currency unit is too small to call a drop. */
const MIN_PRIOR_SPEND = 1;

export interface ClientMarketInput {
  marketplaceName: string;
  now: AuditKpi;
  prior: AuditKpi;
  /** Newest report day (YYYY-MM-DD) or null when there is none. */
  newestReportDay: string | null;
  /** Today as YYYY-MM-DD (injected, so tests need no clock). */
  today: string;
  reconnectRequired: boolean;
}

const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** What needs attention for one client in one marketplace, most serious first. */
export function attentionOf(c: ClientMarketInput): Attention[] {
  const out: Attention[] = [];
  const m = c.marketplaceName;

  if (c.reconnectRequired) {
    out.push({ kind: 'reconnect', severity: 'high', text: `${m}: the Amazon Advertising connection needs to be reconnected.` });
  }
  if (!c.newestReportDay) {
    out.push({ kind: 'no_data', severity: 'high', text: `${m}: no advertising reports have arrived yet.` });
  } else if (daysBetween(c.newestReportDay, c.today) > DATA_STALE_DAYS) {
    out.push({ kind: 'stale_data', severity: 'medium', text: `${m}: the newest report is from ${c.newestReportDay}, more than ${DATA_STALE_DAYS} days old.` });
  }

  if (c.newestReportDay) {
    if (c.now.spend <= 0 && c.prior.spend >= MIN_PRIOR_SPEND) {
      out.push({ kind: 'spend_none', severity: 'high', text: `${m}: no ad spend in this period, against ${Math.round(c.prior.spend)} before.` });
    } else if (c.prior.spend >= MIN_PRIOR_SPEND && c.now.spend > 0) {
      const drop = ((c.prior.spend - c.now.spend) / c.prior.spend) * 100;
      if (drop >= SPEND_DROP_PCT) {
        out.push({ kind: 'spend_dropped', severity: 'medium', text: `${m}: ad spend is down ${Math.round(drop)}% on the period before.` });
      }
    }
    const now = acosPct(c.now);
    const prior = acosPct(c.prior);
    if (now != null && prior != null && prior > 0) {
      const change = ((now - prior) / prior) * 100;
      if (change >= ACOS_WORSE_PCT) {
        out.push({ kind: 'acos_worse', severity: 'medium', text: `${m}: ACoS rose from ${prior}% to ${now}%.` });
      }
    }
  }
  return out.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'high' ? -1 : 1));
}

/** An amount in a marketplace currency as USD, given `rates` = units of each currency per 1 USD. */
export function toUsd(amount: number, currency: string, rates: Record<string, number>): number {
  const rate = rates[currency];
  return rate && rate > 0 ? amount / rate : amount;
}
