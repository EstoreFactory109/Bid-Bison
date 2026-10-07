/**
 * Amazon Marketing Stream configuration.
 *
 * AMS delivers hourly data into SQS queues WE own — one per (Ads region × dataset), and the
 * queue must live in the AWS region Amazon pairs with that Ads region. The queues are created
 * by hand (see the AWS setup guide) and described to the app through AMS_DESTINATIONS.
 *
 * Off unless AMS_ENABLED=true. AMS_ALLOWED_USER_IDS narrows it to a pilot cohort, with the same
 * semantics as AUTOPILOT_ALLOWED_USER_IDS: unset = everyone, set = only those ids.
 */
import { isUserAllowed } from '../utils/autopilot-access.util.js';
import { logger } from '../utils/logger.js';

export const AMS_DATASETS = ['sp-traffic', 'sp-conversion', 'budget-usage'] as const;
export type AmsDataset = typeof AMS_DATASETS[number];

export type AdsRegion = 'na' | 'eu' | 'fe';

export interface AmsDestination {
  queueUrl: string;
  queueArn: string;
  awsRegion: string;
}

export type AmsDestinations = Partial<Record<AdsRegion, Partial<Record<AmsDataset, AmsDestination>>>>;

export const AMS_SUBSCRIPTION_CONTENT_TYPE = 'application/vnd.amazonmarketingstreamsubscriptions.v1+json';

/** arn:aws:sqs:<region>:<account>:<name> → <region> */
export function awsRegionFromArn(arn: string): string | null {
  const parts = arn.split(':');
  return parts.length >= 6 && parts[0] === 'arn' && parts[2] === 'sqs' && parts[3] ? parts[3] : null;
}

/**
 * Parses AMS_DESTINATIONS. Malformed entries are dropped (and reported) rather than thrown, so
 * one typo in one region cannot stop the app from booting.
 */
export function parseDestinations(raw: string | undefined): { destinations: AmsDestinations; errors: string[] } {
  const errors: string[] = [];
  const destinations: AmsDestinations = {};
  if (!raw?.trim()) return { destinations, errors };

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { destinations, errors: ['AMS_DESTINATIONS is not valid JSON'] };
  }
  if (!parsed || typeof parsed !== 'object') return { destinations, errors: ['AMS_DESTINATIONS must be an object'] };

  for (const [region, byDataset] of Object.entries(parsed as Record<string, unknown>)) {
    if (region !== 'na' && region !== 'eu' && region !== 'fe') {
      errors.push(`unknown Ads region "${region}"`);
      continue;
    }
    if (!byDataset || typeof byDataset !== 'object') continue;
    for (const [dataset, dest] of Object.entries(byDataset as Record<string, unknown>)) {
      if (!(AMS_DATASETS as readonly string[]).includes(dataset)) {
        errors.push(`${region}: unsupported dataset "${dataset}"`);
        continue;
      }
      const d = dest as Record<string, unknown> | null;
      const queueUrl = typeof d?.['queueUrl'] === 'string' ? d['queueUrl'] : '';
      const queueArn = typeof d?.['queueArn'] === 'string' ? d['queueArn'] : '';
      const awsRegion = awsRegionFromArn(queueArn);
      if (!queueUrl || !awsRegion) {
        errors.push(`${region}/${dataset}: queueUrl and a valid SQS queueArn are required`);
        continue;
      }
      (destinations[region] ??= {})[dataset as AmsDataset] = { queueUrl, queueArn, awsRegion };
    }
  }
  return { destinations, errors };
}

export const AMS_ALLOWLIST_ENV = 'AMS_ALLOWED_USER_IDS';

export function isAmsEnabled(): boolean {
  return process.env['AMS_ENABLED'] === 'true';
}

export function isAmsAllowedForUser(userId: string | number): boolean {
  return isAmsEnabled() && isUserAllowed(userId, process.env[AMS_ALLOWLIST_ENV]);
}

let cached: AmsDestinations | null = null;

export function getAmsDestinations(): AmsDestinations {
  if (cached) return cached;
  const { destinations, errors } = parseDestinations(process.env['AMS_DESTINATIONS']);
  for (const e of errors) logger.warn(`ams: AMS_DESTINATIONS — ${e}`);
  cached = destinations;
  return cached;
}

export function getAmsCredentials(): { accessKeyId: string; secretAccessKey: string } | undefined {
  const accessKeyId = process.env['AMS_AWS_ACCESS_KEY_ID'];
  const secretAccessKey = process.env['AMS_AWS_SECRET_ACCESS_KEY'];
  // Unset → fall back to the SDK's default chain (instance role, env, profile).
  return accessKeyId && secretAccessKey ? { accessKeyId, secretAccessKey } : undefined;
}
