/**
 * UTM tagging for lifecycle email links (spec section 10):
 *   utm_source=email & utm_medium=lifecycle & utm_campaign=flow{N}_email{NN}
 *
 * Links that go through our own API (click tracking, unsubscribe) are not
 * tagged in the email itself — the click-tracking redirect appends the tags to
 * the final destination instead, so the tags land where analytics can see them.
 */

/**
 * `flow1_email02`, `flow4_email03a`, `flow5_weekly` — the lifecycle email keys —
 * and `flow5_weekly_slot3`, a weekly report carrying rotating slot 3.
 */
const LIFECYCLE_SOURCE = /^flow\d+_(email\d{2}[a-z]?|weekly(_slot[1-5])?)$/;

export function isLifecycleSource(sourceEmail: string): boolean {
  return LIFECYCLE_SOURCE.test(sourceEmail);
}

/** Spec: flow{N}_email{NN}; the weekly report is flow5_weekly plus utm_content=slot{N}. */
export function lifecycleUtm(emailKey: string): Record<string, string> {
  const weekly = emailKey.match(/^(flow5_weekly)_(slot[1-5])$/);
  if (weekly) return { utm_source: 'email', utm_medium: 'lifecycle', utm_campaign: weekly[1]!, utm_content: weekly[2]! };
  return { utm_source: 'email', utm_medium: 'lifecycle', utm_campaign: emailKey };
}

/**
 * Appends UTM parameters to a URL, keeping any fragment last. `separator` is
 * '&amp;' when the URL sits inside an HTML attribute. A URL that already carries
 * a utm_source is returned unchanged.
 */
export function appendUtm(url: string, utm: Record<string, string>, separator = '&'): string {
  if (/[?&]utm_source=/.test(url)) return url;
  const hashAt = url.indexOf('#');
  const base = hashAt === -1 ? url : url.slice(0, hashAt);
  const hash = hashAt === -1 ? '' : url.slice(hashAt);
  const query = Object.entries(utm)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join(separator);
  const joiner = base.includes('?') ? separator : '?';
  return `${base}${joiner}${query}${hash}`;
}
