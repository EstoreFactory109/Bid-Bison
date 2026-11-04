/**
 * Where a signup came from, read at the moment the sign-up form submits.
 *
 * bidbison.com's site.js stores first- and last-touch attribution in the `bb_attr`
 * cookie on `.bidbison.com` (90 days) and appends the same params to every link into
 * the app. URL params on the sign-up page win over the cookie: they are the click
 * that brought the user here. The Meta browser ids (`_fbp`, `_fbc`) let the backend's
 * server-side events be matched to this browser.
 *
 * Sent as `acquisition` on POST /sign-up — not `attribution`, which is the Amazon
 * 7d/14d window parameter elsewhere in this app.
 */

export const ACQUISITION_KEYS = [
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "gclid", "gbraid", "wbraid", "fbclid",
] as const;

type Touch = Partial<Record<(typeof ACQUISITION_KEYS)[number] | "landing_page" | "referrer", string>>;

export interface Acquisition {
  first_touch: Touch;
  last_touch: Touch;
  fbp: string | null;
  fbc: string | null;
  signup_page: string;
}

function readCookie(name: string): string | null {
  const match = document.cookie.match(new RegExp(`(?:^|; )${name}=([^;]*)`));
  return match ? match[1]! : null;
}

function readStored(): { first?: Touch; last?: Touch } {
  try {
    const raw = readCookie("bb_attr");
    const parsed = raw ? JSON.parse(decodeURIComponent(raw)) : {};
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function pick(params: URLSearchParams): Touch {
  const out: Touch = {};
  for (const k of ACQUISITION_KEYS) {
    const v = params.get(k);
    if (v) out[k] = v;
  }
  return out;
}

export function getAcquisition(): Acquisition {
  const stored = readStored();
  const params = new URLSearchParams(window.location.search);
  const fromUrl = pick(params);
  const fbclid = fromUrl.fbclid ?? stored.last?.fbclid;

  return {
    first_touch: { ...(stored.first ?? {}), ...fromUrl },
    last_touch: { ...(stored.last ?? {}), ...fromUrl },
    fbp: readCookie("_fbp"),
    // Meta's documented format when the pixel has not set _fbc yet.
    fbc: readCookie("_fbc") ?? (fbclid ? `fb.1.${Date.now()}.${fbclid}` : null),
    signup_page: window.location.pathname,
  };
}
