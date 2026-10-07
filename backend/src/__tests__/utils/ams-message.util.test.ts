import { describe, expect, it } from 'vitest';
import {
  isTrustedSubscribeUrl, mapBudgetRow, mapConversionRow, mapTrafficRow, parseAmsMessage,
  recordCampaignId, recordDataset, toMysqlUtc, TRAFFIC_COLUMNS, CONVERSION_COLUMNS, BUDGET_COLUMNS,
} from '../../utils/ams-message.util.js';
import { awsRegionFromArn, parseDestinations } from '../../config/ams.config.js';

const envelope = (body: Record<string, unknown>) => JSON.stringify(body);

describe('parseAmsMessage', () => {
  it('recognises an SNS subscription confirmation', () => {
    const p = parseAmsMessage(envelope({
      Type: 'SubscriptionConfirmation',
      SubscribeURL: 'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=abc',
      TopicArn: 'arn:aws:sns:us-east-1:123:topic',
    }));
    expect(p).toEqual({
      kind: 'confirmation',
      subscribeUrl: 'https://sns.us-east-1.amazonaws.com/?Action=ConfirmSubscription&Token=abc',
      topicArn: 'arn:aws:sns:us-east-1:123:topic',
    });
  });

  // The queue body is untrusted: following an arbitrary URL from it would be an SSRF.
  it('refuses to confirm via a URL that is not SNS', () => {
    const p = parseAmsMessage(envelope({ Type: 'SubscriptionConfirmation', SubscribeURL: 'https://evil.example.com/x' }));
    expect(p.kind).toBe('invalid');
  });

  it('unwraps a Notification carrying one record', () => {
    const p = parseAmsMessage(envelope({ Type: 'Notification', Message: JSON.stringify({ idempotency_id: 'a' }) }));
    expect(p).toEqual({ kind: 'records', records: [{ idempotency_id: 'a' }] });
  });

  it('unwraps a Notification carrying an array of records', () => {
    const p = parseAmsMessage(envelope({ Type: 'Notification', Message: JSON.stringify([{ a: 1 }, { a: 2 }]) }));
    expect(p.kind === 'records' && p.records.length).toBe(2);
  });

  it('accepts a raw-delivery record without an envelope', () => {
    expect(parseAmsMessage(JSON.stringify({ idempotency_id: 'x', dataset_id: 'sp-traffic' })))
      .toEqual({ kind: 'records', records: [{ idempotency_id: 'x', dataset_id: 'sp-traffic' }] });
  });

  it('treats other SNS control messages as empty (safe to delete)', () => {
    expect(parseAmsMessage(envelope({ Type: 'UnsubscribeConfirmation' }))).toEqual({ kind: 'records', records: [] });
  });

  it('flags garbage as invalid so SQS can dead-letter it', () => {
    expect(parseAmsMessage('not json').kind).toBe('invalid');
    expect(parseAmsMessage(undefined).kind).toBe('invalid');
    expect(parseAmsMessage(envelope({ Type: 'Notification', Message: '{oops' })).kind).toBe('invalid');
  });
});

describe('isTrustedSubscribeUrl', () => {
  it.each([
    ['https://sns.eu-west-1.amazonaws.com/?a=b', true],
    ['http://sns.eu-west-1.amazonaws.com/?a=b', false],
    ['https://sns.eu-west-1.amazonaws.com.evil.com/', false],
    ['https://evilsns.us-east-1.amazonaws.com/', false],
    ['nonsense', false],
  ])('%s → %s', (url, ok) => expect(isTrustedSubscribeUrl(url)).toBe(ok));
});

describe('row mappers', () => {
  const traffic = {
    idempotency_id: 'id-1', dataset_id: 'sp-traffic', marketplace_id: 'ATVPDKIKX0DER', advertiser_id: '99',
    campaign_id: 111, ad_group_id: 222, ad_id: 333, keyword_id: 444, keyword_text: 'yoga mat', match_type: 'EXACT',
    placement: 'Top of Search', time_window_start: '2026-10-05T14:00:00Z', impressions: 100, clicks: '7', cost: 3.21,
    currency: 'USD',
  };

  it('maps sp-traffic in TRAFFIC_COLUMNS order with a UTC hour', () => {
    const row = mapTrafficRow(traffic, 1700000000)!;
    expect(row).toHaveLength(TRAFFIC_COLUMNS.length);
    expect(row[TRAFFIC_COLUMNS.indexOf('campaign_id')]).toBe('111');
    expect(row[TRAFFIC_COLUMNS.indexOf('time_window_start')]).toBe('2026-10-05 14:00:00');
    expect(row[TRAFFIC_COLUMNS.indexOf('clicks')]).toBe(7);
    expect(row[TRAFFIC_COLUMNS.indexOf('cost')]).toBe(3.21);
  });

  it('rejects records missing the keys an upsert needs', () => {
    expect(mapTrafficRow({ ...traffic, idempotency_id: undefined }, 1)).toBeNull();
    expect(mapTrafficRow({ ...traffic, time_window_start: 'garbage' }, 1)).toBeNull();
  });

  it('maps sp-conversion and zero-fills absent metrics', () => {
    const row = mapConversionRow({ ...traffic, attributed_sales_7d: 25.5 }, 1)!;
    expect(row).toHaveLength(CONVERSION_COLUMNS.length);
    expect(row[CONVERSION_COLUMNS.indexOf('attributed_sales_7d')]).toBe(25.5);
    expect(row[CONVERSION_COLUMNS.indexOf('attributed_conversions_7d')]).toBe(0);
  });

  it('maps budget-usage', () => {
    const row = mapBudgetRow({
      budget_scope_id: '111', budget_scope_type: 'campaign', advertising_product_type: 'SP',
      budget: 50, budget_usage_percentage: 82.5, usage_updated_timestamp: '2026-10-05T14:37:00Z',
    }, 1)!;
    expect(row).toHaveLength(BUDGET_COLUMNS.length);
    expect(row[BUDGET_COLUMNS.indexOf('budget_scope_type')]).toBe('CAMPAIGN');
    expect(row[BUDGET_COLUMNS.indexOf('advertising_product_type')]).toBe('sp');
    expect(row[BUDGET_COLUMNS.indexOf('usage_updated_at')]).toBe('2026-10-05 14:37:00');
  });

  it('finds the campaign behind a record for routing', () => {
    expect(recordCampaignId({ campaign_id: 5 })).toBe('5');
    expect(recordCampaignId({ budget_scope_type: 'CAMPAIGN', budget_scope_id: '6' })).toBe('6');
    expect(recordCampaignId({ budget_scope_type: 'PORTFOLIO', budget_scope_id: '7' })).toBeNull();
  });

  it('prefers the record dataset over the queue it arrived on', () => {
    expect(recordDataset({ dataset_id: 'sp-conversion' }, 'sp-traffic')).toBe('sp-conversion');
    expect(recordDataset({}, 'sp-traffic')).toBe('sp-traffic');
  });

  it('toMysqlUtc converts ISO-8601 with offsets to UTC', () => {
    expect(toMysqlUtc('2026-10-05T10:00:00-04:00')).toBe('2026-10-05 14:00:00');
    expect(toMysqlUtc(null)).toBeNull();
  });
});

describe('parseDestinations', () => {
  const arn = (r: string, n: string) => `arn:aws:sqs:${r}:123456789012:${n}`;

  it('parses a valid map and derives the AWS region from the ARN', () => {
    const { destinations, errors } = parseDestinations(JSON.stringify({
      na: { 'sp-traffic': { queueUrl: 'https://sqs.us-east-1.amazonaws.com/1/q', queueArn: arn('us-east-1', 'q') } },
    }));
    expect(errors).toEqual([]);
    expect(destinations.na?.['sp-traffic']?.awsRegion).toBe('us-east-1');
  });

  it('drops bad entries without failing the rest', () => {
    const { destinations, errors } = parseDestinations(JSON.stringify({
      na: {
        'sp-traffic': { queueUrl: 'u', queueArn: 'not-an-arn' },
        'sp-conversion': { queueUrl: 'u', queueArn: arn('us-east-1', 'c') },
        'sd-traffic': { queueUrl: 'u', queueArn: arn('us-east-1', 'd') },
      },
      mars: {},
    }));
    expect(Object.keys(destinations.na ?? {})).toEqual(['sp-conversion']);
    expect(errors).toHaveLength(3);
  });

  it('treats unset and invalid JSON as empty', () => {
    expect(parseDestinations(undefined).destinations).toEqual({});
    expect(parseDestinations('{').errors).toEqual(['AMS_DESTINATIONS is not valid JSON']);
  });

  it('awsRegionFromArn only accepts SQS ARNs', () => {
    expect(awsRegionFromArn(arn('eu-west-1', 'x'))).toBe('eu-west-1');
    expect(awsRegionFromArn('arn:aws:sns:eu-west-1:1:x')).toBeNull();
  });
});
