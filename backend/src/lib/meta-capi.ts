/**
 * meta-capi.ts — Meta Conversions API (server-side pixel events).
 *
 * The browser pixel fires the same events; Meta keeps one of each pair because both
 * carry the same `event_id`. The server copy exists because it cannot be blocked by an
 * ad blocker and still fires when the user closes the tab (the Stripe webhook).
 *
 * Config:
 *   META_CAPI_TOKEN      — Events Manager → dataset → Settings → Conversions API. Unset
 *                          means every call is a no-op (local dev, staging without a token).
 *   META_PIXEL_ID        — dataset id (default: the BidBison pixel).
 *   META_GRAPH_VERSION   — Graph API version (default v21.0).
 *   META_TEST_EVENT_CODE — Events Manager → Test events. Only while testing; remove for go-live.
 *
 * Never throws: a tracking failure must not fail a signup or a webhook.
 */

import crypto from 'crypto';
import { logger } from '../utils/logger.js';

const DEFAULT_PIXEL_ID = '1512950013707209';
const EVENT_SOURCE_URL = 'https://members.bidbison.com/';
const TIMEOUT_MS = 10_000;

export type MetaEventName = 'CompleteRegistration' | 'StartTrial' | 'Subscribe' | 'Purchase' | 'Schedule';

export interface MetaUser {
  id: number | string;
  email: string;
  first_name?: string | null;
  last_name?: string | null;
  contact_no?: string | null;
  /** ISO-3166 alpha-2. Anything else is not sent. */
  country?: string | null;
  fbp?: string | null;
  fbc?: string | null;
  ip?: string | null;
  user_agent?: string | null;
}

export interface MetaEvent {
  name: MetaEventName;
  /** Must equal the browser fbq eventID, or Meta counts the event twice. */
  eventId: string;
  user: MetaUser;
  customData?: Record<string, unknown>;
}

function sha256(value: string | null | undefined): string | undefined {
  const v = value?.trim().toLowerCase();
  return v ? crypto.createHash('sha256').update(v).digest('hex') : undefined;
}

export function isMetaCapiEnabled(): boolean {
  return Boolean(process.env['META_CAPI_TOKEN']);
}

/** The payload Meta receives. Exported for tests. */
export function buildMetaPayload(event: MetaEvent, nowSeconds = Math.floor(Date.now() / 1000)): Record<string, unknown> {
  const u = event.user;
  const phoneDigits = u.contact_no?.replace(/\D/g, '');
  const country = u.country && /^[a-z]{2}$/i.test(u.country.trim()) ? u.country : null;

  const userData: Record<string, unknown> = {
    em: [sha256(u.email)],
    ph: phoneDigits ? [sha256(phoneDigits)] : undefined,
    fn: u.first_name ? [sha256(u.first_name)] : undefined,
    ln: u.last_name ? [sha256(u.last_name)] : undefined,
    country: country ? [sha256(country)] : undefined,
    external_id: [sha256(String(u.id))],
    fbp: u.fbp || undefined,
    fbc: u.fbc || undefined,
    client_ip_address: u.ip || undefined,
    client_user_agent: u.user_agent || undefined,
  };

  const payload: Record<string, unknown> = {
    data: [{
      event_name: event.name,
      event_time: nowSeconds,
      event_id: event.eventId,
      action_source: 'website',
      event_source_url: EVENT_SOURCE_URL,
      user_data: userData,
      ...(event.customData ? { custom_data: event.customData } : {}),
    }],
  };
  const testCode = process.env['META_TEST_EVENT_CODE'];
  if (testCode) payload['test_event_code'] = testCode;
  return payload;
}

export async function sendMetaEvent(event: MetaEvent): Promise<boolean> {
  const token = process.env['META_CAPI_TOKEN'];
  if (!token) return false;

  const pixelId = process.env['META_PIXEL_ID'] || DEFAULT_PIXEL_ID;
  const version = process.env['META_GRAPH_VERSION'] || 'v21.0';
  const url = `https://graph.facebook.com/${version}/${pixelId}/events?access_token=${encodeURIComponent(token)}`;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(buildMetaPayload(event)),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) {
      logger.warn(`meta-capi: ${event.name} userId=${event.user.id} rejected ${res.status}: ${(await res.text()).slice(0, 500)}`);
      return false;
    }
    logger.info(`meta-capi: sent ${event.name} userId=${event.user.id} eventId=${event.eventId}`);
    return true;
  } catch (err) {
    logger.warn(`meta-capi: ${event.name} userId=${event.user.id} failed: ${String(err)}`);
    return false;
  }
}
