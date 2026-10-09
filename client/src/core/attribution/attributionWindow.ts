/**
 * The attribution window Sponsored Products sales, orders and units are reported on.
 *
 * Amazon stores SP conversions on both a 7-day and a 14-day click-attribution window.
 * The Ads console shows sellers the 7-day figures and vendors the 14-day ones, so the
 * seller picks which one every report screen uses. Sponsored Brands (14-day only) and
 * Sponsored Display (one figure) are not affected by the choice.
 *
 * ONE SELECTION FOR THE WHOLE APP. The choice lives here, in a tiny module-level store
 * persisted to localStorage, so choosing 14-day on the dashboard carries over to every
 * report page and survives a reload. Components read it with `useAttributionWindow()`;
 * the axios request interceptor in core/api/httpClient reads it with
 * `getAttributionWindow()` and appends `attribution=<window>` to every request that
 * `shouldSendAttribution()` accepts — which is why no page builds the parameter itself.
 *
 * Storage access is wrapped in try/catch: a private window or blocked storage just
 * means the choice is not remembered, never a broken page.
 */

import { useSyncExternalStore } from "react";

export type AttributionWindow = "7d" | "14d";

export const ATTRIBUTION_WINDOWS: readonly AttributionWindow[] = ["7d", "14d"];

/** Matches the Amazon Ads console for sellers. */
export const DEFAULT_ATTRIBUTION_WINDOW: AttributionWindow = "7d";

export const ATTRIBUTION_STORAGE_KEY = "attribution_window";

/** Name of the query parameter the backend reads (see backend attribution-window.util). */
export const ATTRIBUTION_PARAM = "attribution";

export function normalizeAttributionWindow(value: unknown): AttributionWindow {
  return value === "14d" ? "14d" : DEFAULT_ATTRIBUTION_WINDOW;
}

function readStored(): AttributionWindow {
  try {
    return normalizeAttributionWindow(window.localStorage.getItem(ATTRIBUTION_STORAGE_KEY));
  } catch {
    return DEFAULT_ATTRIBUTION_WINDOW;
  }
}

let current: AttributionWindow = readStored();
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((fn) => fn());
}

export function getAttributionWindow(): AttributionWindow {
  return current;
}

export function setAttributionWindow(next: AttributionWindow): void {
  const value = normalizeAttributionWindow(next);
  if (value === current) return;
  current = value;
  try {
    window.localStorage.setItem(ATTRIBUTION_STORAGE_KEY, value);
  } catch {
    // Not remembered across reloads; the in-memory choice still applies.
  }
  notify();
}

export function subscribeAttributionWindow(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// Another tab changed the choice: follow it, so two open tabs never disagree.
if (typeof window !== "undefined") {
  try {
    window.addEventListener("storage", (e: StorageEvent) => {
      if (e.key !== ATTRIBUTION_STORAGE_KEY && e.key !== null) return;
      const next = readStored();
      if (next !== current) {
        current = next;
        notify();
      }
    });
  } catch {
    // No storage events available; each tab keeps its own choice.
  }
}

/** `[window, setWindow]`. Re-renders whenever the choice changes, from any page or tab. */
export function useAttributionWindow(): [AttributionWindow, (next: AttributionWindow) => void] {
  const value = useSyncExternalStore(subscribeAttributionWindow, getAttributionWindow, getAttributionWindow);
  return [value, setAttributionWindow];
}

/**
 * API paths (relative to the API base URL) whose figures include Sponsored Products
 * sales/orders: the dashboard and every report table. Anything else — AI, rules,
 * autopilot, keyword harvesting, writes — never carries the parameter, so the
 * backend reports those on its default window regardless of the toggle.
 */
const ATTRIBUTION_PATH_PREFIXES: readonly string[] = [
  "advertising/dashboard/",
  "advertising/get-all-campaigns-list",
  "advertising/campaigns/analytics",
  "advertising/campaigns/list",
  "advertising/campaigns/export",
  "advertising/get-all-portfolios",
  "advertising/ad-group-list",
  "advertising/campaign-placements",
  "advertising/portfolio-campaigns",
  "advertising/product-analytics/",
  "advertising/product-targeting",
  "targeting/keyword-list",
  "targeting/keyword-search-term",
  "targeting/product-search-term",
  "targeting/product-audience-list",
];

/** The path part of a request URL, relative to the API root, without a leading slash or query. */
function relativePath(url: string): string {
  let path = url.split("?")[0].split("#")[0];
  const apiRoot = path.indexOf("/api/v1/");
  if (apiRoot !== -1) path = path.slice(apiRoot + "/api/v1/".length);
  return path.replace(/^\/+/, "");
}

export function shouldSendAttribution(url: string | undefined): boolean {
  if (!url) return false;
  const path = relativePath(url);
  return ATTRIBUTION_PATH_PREFIXES.some((prefix) => {
    if (!path.startsWith(prefix)) return false;
    // A prefix without a trailing slash names one endpoint: "advertising/campaigns/list"
    // must not also match "advertising/campaigns/list-foo".
    const rest = path.slice(prefix.length);
    return prefix.endsWith("/") || rest === "" || rest.startsWith("/");
  });
}

/** True when the URL already names a window explicitly; the interceptor then leaves it alone. */
export function urlHasAttributionParam(url: string | undefined): boolean {
  if (!url) return false;
  const query = url.split("?")[1] ?? "";
  return query.split("&").some((pair) => pair.split("=")[0] === ATTRIBUTION_PARAM);
}
