import type { AcquisitionInput, AcquisitionTouch } from '../models/user.model.js';

/**
 * Turns what the sign-up form reports about where a user came from into the
 * `users` acquisition columns.
 *
 * The input is browser-supplied, so every value is trimmed and length-capped to
 * its column — a junk value is stored short, never rejected, because a signup
 * must not fail over its attribution.
 */

const TOUCH_KEYS = [
  'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content',
  'gclid', 'gbraid', 'wbraid', 'fbclid', 'landing_page', 'referrer',
] as const satisfies readonly (keyof AcquisitionTouch)[];

export interface AcquisitionColumns {
  acquisition: string | null;
  acq_source: string;
  acq_medium: string | null;
  acq_campaign: string | null;
  gclid: string | null;
  fbclid: string | null;
  fbp: string | null;
  fbc: string | null;
  signup_ip: string | null;
  signup_user_agent: string | null;
}

function clip(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const v = value.trim();
  return v ? v.slice(0, max) : null;
}

function cleanTouch(touch: AcquisitionTouch | undefined): AcquisitionTouch {
  const out: AcquisitionTouch = {};
  if (!touch) return out;
  for (const k of TOUCH_KEYS) {
    const v = clip(touch[k], 512);
    if (v) out[k] = v;
  }
  return out;
}

export function toAcquisitionColumns(input: AcquisitionInput | undefined): AcquisitionColumns {
  const first = cleanTouch(input?.first_touch);
  const last = cleanTouch(input?.last_touch);
  const hasTouch = Object.keys(first).length > 0 || Object.keys(last).length > 0;
  const signupPage = clip(input?.signup_page, 255);

  const raw = hasTouch || signupPage
    ? JSON.stringify({ first_touch: first, last_touch: last, ...(signupPage ? { signup_page: signupPage } : {}) })
    : null;

  return {
    acquisition:       raw,
    acq_source:        clip(last.utm_source, 255) ?? 'direct',
    acq_medium:        clip(last.utm_medium, 255),
    acq_campaign:      clip(last.utm_campaign, 255),
    // A click id from either touch still identifies the ad; prefer the latest.
    gclid:             clip(last.gclid ?? first.gclid, 255),
    fbclid:            clip(last.fbclid ?? first.fbclid, 255),
    fbp:               clip(input?.fbp, 255),
    fbc:               clip(input?.fbc, 512),
    signup_ip:         clip(input?.ip, 64),
    signup_user_agent: clip(input?.user_agent, 512),
  };
}
