/**
 * Pure parsing for Amazon Marketing Stream messages as they arrive on SQS.
 *
 * AMS publishes through SNS, so an SQS body is normally an SNS envelope:
 *   { Type: 'SubscriptionConfirmation', SubscribeURL, ... }  — must be confirmed once
 *   { Type: 'Notification', Message: '<json record or array>' }
 * A queue with raw delivery enabled would hand us the record itself; both are accepted.
 */

export type AmsRecord = Record<string, unknown>;

export type ParsedAmsMessage =
  | { kind: 'confirmation'; subscribeUrl: string; topicArn: string | null }
  | { kind: 'records'; records: AmsRecord[] }
  | { kind: 'invalid'; reason: string };

const SNS_HOST = /^sns\.[a-z0-9-]+\.amazonaws\.com(\.cn)?$/;

/** Only ever follow a SubscribeURL that points at SNS itself — the queue body is untrusted. */
export function isTrustedSubscribeUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === 'https:' && SNS_HOST.test(u.hostname);
  } catch {
    return false;
  }
}

function toRecords(value: unknown): AmsRecord[] {
  const list = Array.isArray(value) ? value : [value];
  return list.filter((r): r is AmsRecord => !!r && typeof r === 'object' && !Array.isArray(r));
}

export function parseAmsMessage(body: string | undefined): ParsedAmsMessage {
  if (!body) return { kind: 'invalid', reason: 'empty body' };
  let outer: unknown;
  try {
    outer = JSON.parse(body);
  } catch {
    return { kind: 'invalid', reason: 'body is not JSON' };
  }
  if (!outer || typeof outer !== 'object') return { kind: 'invalid', reason: 'body is not an object' };
  const env = outer as Record<string, unknown>;

  if (env['Type'] === 'SubscriptionConfirmation') {
    const url = typeof env['SubscribeURL'] === 'string' ? env['SubscribeURL'] : '';
    if (!isTrustedSubscribeUrl(url)) return { kind: 'invalid', reason: `untrusted SubscribeURL "${url}"` };
    return { kind: 'confirmation', subscribeUrl: url, topicArn: (env['TopicArn'] as string) ?? null };
  }

  if (env['Type'] === 'Notification') {
    const msg = env['Message'];
    if (typeof msg !== 'string') return { kind: 'invalid', reason: 'Notification without Message' };
    try {
      const records = toRecords(JSON.parse(msg));
      return records.length ? { kind: 'records', records } : { kind: 'invalid', reason: 'Notification with no records' };
    } catch {
      return { kind: 'invalid', reason: 'Notification Message is not JSON' };
    }
  }

  // Other SNS control messages (UnsubscribeConfirmation) carry no data.
  if (typeof env['Type'] === 'string') return { kind: 'records', records: [] };

  const records = toRecords(outer);
  return records.length ? { kind: 'records', records } : { kind: 'invalid', reason: 'no records' };
}

/** dataset_id on the record wins; otherwise the dataset the queue was configured for. */
export function recordDataset(record: AmsRecord, queueDataset: string): string {
  const d = record['dataset_id'] ?? record['datasetId'];
  return typeof d === 'string' && d ? d : queueDataset;
}

/** ISO-8601 → 'YYYY-MM-DD HH:MM:SS' (UTC) for a MySQL DATETIME; null when unparseable. */
export function toMysqlUtc(value: unknown): string | null {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 19).replace('T', ' ');
}

const str = (v: unknown): string | null =>
  v === null || v === undefined || v === '' ? null : String(v);
const num = (v: unknown): number => {
  const n = Number(v);
  return Number.isFinite(n) ? n : 0;
};

/** Column order of ams_sp_traffic_hourly inserts. */
export const TRAFFIC_COLUMNS = [
  'idempotency_id', 'marketplace_id', 'campaign_id', 'ad_group_id', 'ad_id', 'keyword_id',
  'keyword_text', 'match_type', 'placement', 'time_window_start', 'impressions', 'clicks',
  'cost', 'currency', 'received_at',
] as const;

export function mapTrafficRow(r: AmsRecord, receivedAt: number): unknown[] | null {
  const id = str(r['idempotency_id']);
  const campaignId = str(r['campaign_id']);
  const hour = toMysqlUtc(r['time_window_start']);
  if (!id || !campaignId || !hour) return null;
  return [
    id, str(r['marketplace_id']), campaignId, str(r['ad_group_id']), str(r['ad_id']),
    str(r['keyword_id'] ?? r['target_id']), str(r['keyword_text'])?.slice(0, 512) ?? null,
    str(r['match_type']), str(r['placement']), hour,
    num(r['impressions']), num(r['clicks']), num(r['cost']), str(r['currency']), receivedAt,
  ];
}

/** Column order of ams_sp_conversion_hourly inserts. */
export const CONVERSION_COLUMNS = [
  'idempotency_id', 'marketplace_id', 'campaign_id', 'ad_group_id', 'ad_id', 'keyword_id',
  'keyword_text', 'match_type', 'placement', 'time_window_start',
  'attributed_conversions_1d', 'attributed_conversions_7d', 'attributed_conversions_14d',
  'attributed_units_ordered_7d', 'attributed_sales_1d', 'attributed_sales_7d', 'attributed_sales_14d',
  'currency', 'received_at',
] as const;

export function mapConversionRow(r: AmsRecord, receivedAt: number): unknown[] | null {
  const id = str(r['idempotency_id']);
  const campaignId = str(r['campaign_id']);
  const hour = toMysqlUtc(r['time_window_start']);
  if (!id || !campaignId || !hour) return null;
  return [
    id, str(r['marketplace_id']), campaignId, str(r['ad_group_id']), str(r['ad_id']),
    str(r['keyword_id'] ?? r['target_id']), str(r['keyword_text'])?.slice(0, 512) ?? null,
    str(r['match_type']), str(r['placement']), hour,
    num(r['attributed_conversions_1d']), num(r['attributed_conversions_7d']), num(r['attributed_conversions_14d']),
    num(r['attributed_units_ordered_7d']),
    num(r['attributed_sales_1d']), num(r['attributed_sales_7d']), num(r['attributed_sales_14d']),
    str(r['currency']), receivedAt,
  ];
}

/** Column order of ams_budget_usage inserts. */
export const BUDGET_COLUMNS = [
  'marketplace_id', 'budget_scope_type', 'budget_scope_id', 'advertising_product_type',
  'budget', 'budget_usage_percentage', 'usage_updated_at', 'received_at',
] as const;

export function mapBudgetRow(r: AmsRecord, receivedAt: number): unknown[] | null {
  const scopeId = str(r['budget_scope_id']);
  const updated = toMysqlUtc(r['usage_updated_timestamp']);
  if (!scopeId || !updated) return null;
  return [
    str(r['marketplace_id']), (str(r['budget_scope_type']) ?? 'CAMPAIGN').toUpperCase(), scopeId,
    str(r['advertising_product_type'])?.toLowerCase() ?? null,
    num(r['budget']), num(r['budget_usage_percentage']), updated, receivedAt,
  ];
}

/** The campaign a record belongs to — used to learn which tenant an advertiser_id is. */
export function recordCampaignId(r: AmsRecord): string | null {
  const c = str(r['campaign_id']);
  if (c) return c;
  return String(r['budget_scope_type'] ?? '').toUpperCase() === 'CAMPAIGN' ? str(r['budget_scope_id']) : null;
}
