/**
 * Activity tracker for the admin "User Activity" page (backend services/user-activity.service.ts).
 *
 * For a customer session (seller, organization, agency; an admin or account manager inside one
 * of those counts too, the server labels it from the token), it tells the server:
 *   - a page was opened (a new `visitId` per page),
 *   - every 30 s that someone is still there, but only while the tab is visible AND there was
 *     a move, key, scroll or touch in the last 5 minutes, and
 *   - once more when the page is left (navigation, hidden tab, closed tab), so a page left
 *     before its first heartbeat still gets its real time. Skipped when already idle.
 * So an open-but-ignored tab, or the app's own polling, never counts as active.
 *
 * Visits within 30 minutes of each other share an `activityId` (per tab): one sitting.
 * Plain `fetch`, not httpClient: a failure must never show, and a 401 here must never log
 * the user out.
 */
import { API_BASE_URL } from "../api/endpointConfig";
import { safeCookie, safeLocal } from "../storage/safeStorage";
import { STORAGE_KEYS } from "../storage/storageKeys";
import { getAuthToken, getUserId } from "../auth/tokenStorage";

export const HEARTBEAT_MS = 30 * 1000;
export const IDLE_MS = 5 * 60 * 1000;
const SITTING_GAP_MS = 30 * 60 * 1000;
const SITTING_KEY = "bb_activity_sitting";
const INPUT_EVENTS = ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "wheel"] as const;
const CUSTOMER_TYPES = new Set(["2", "3", "4"]);

const state: { started: boolean; visitId: string | null; path: string | null; /** Whose session the visit belongs to (user id and type). */
  who: string | null; lastInputAt: number; timer: ReturnType<typeof setInterval> | null } = {
  started: false, visitId: null, path: null, who: null, lastInputAt: 0, timer: null,
};

const newId = (): string =>
  globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;

const isVisible = () => typeof document === "undefined" || document.visibilityState === "visible";
const recentlyActive = () => Date.now() - state.lastInputAt < IDLE_MS;

/** The current sitting's id; a new one after 30 minutes without a ping. */
const sittingId = (): string => {
  const now = Date.now();
  let sitting: { id?: string; at?: number } | null = null;
  try { sitting = JSON.parse(sessionStorage.getItem(SITTING_KEY) || "null"); } catch { /* new sitting */ }
  if (!sitting?.id || now - (sitting.at || 0) > SITTING_GAP_MS) sitting = { id: newId() };
  sitting.at = now;
  try { sessionStorage.setItem(SITTING_KEY, JSON.stringify(sitting)); } catch { /* fine */ }
  return sitting.id as string;
};

/**
 * The token whose account is being used. An agency on its own console sends its main token
 * (getAuthToken would give the selected client's). An agency logged into a client is marked
 * `via: agency`, so the visit is not counted as the client's own.
 */
const sessionInfo = (): { token: string; who: string; extra: Record<string, unknown> } | null => {
  const userType = safeLocal.get(STORAGE_KEYS.USER_TYPE);
  if (!userType || !CUSTOMER_TYPES.has(userType)) return null;
  const token = userType === "2" ? safeCookie.get(STORAGE_KEYS.TOKEN) : getAuthToken().token;
  if (!token) return null;
  // Whose session it is; a refreshed token keeps the same one.
  const who = `${String(getUserId() ?? "")}:${userType}`;
  const parent = safeLocal.getJson<{ user_data?: string }>("agency_parent_data");
  if (!parent) return { token, who, extra: {} };
  let agencyId: unknown = null;
  try { agencyId = JSON.parse(String(parent.user_data ?? "null"))?.id ?? null; } catch { /* unnamed */ }
  return { token, who, extra: { via: "agency", agency_id: agencyId } };
};

const send = (type: "view" | "beat") => {
  if (!state.visitId) return;
  const session = sessionInfo();
  // Another account now (switch, sign-out): this visit is not theirs.
  if (!session || session.who !== state.who) return;
  try {
    fetch(`${API_BASE_URL}activity/ping`, {
      method: "POST",
      keepalive: true,
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.token}` },
      body: JSON.stringify({ type, visitId: state.visitId, activityId: sittingId(), path: state.path, ...session.extra }),
    }).catch(() => {});
  } catch { /* never disturb the app */ }
};

const onInput = () => { state.lastInputAt = Date.now(); };

/** Closes the current visit with its real end time. */
const closeVisit = () => {
  if (state.visitId && recentlyActive()) send("beat");
};

const onVisibility = () => {
  if (!isVisible()) { closeVisit(); return; }
  onInput(); // coming back to the tab is itself a sign someone is there
  send("beat");
};

/** Start once per page load. */
export const startActivityTracking = (): void => {
  if (state.started || typeof window === "undefined") return;
  state.started = true;
  state.lastInputAt = Date.now();
  INPUT_EVENTS.forEach((e) => window.addEventListener(e, onInput, { passive: true }));
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", closeVisit);
  state.timer = setInterval(() => {
    if (state.visitId && isVisible() && recentlyActive()) send("beat");
  }, HEARTBEAT_MS);
};

/** Call on every route change. The server decides which paths are recorded. */
export const trackPage = (pathname: string): void => {
  const session = sessionInfo();
  if (pathname === state.path && state.visitId && session?.who === state.who) return;
  closeVisit(); // the page being left gets its time up to now
  if (!session) {
    state.visitId = null;
    state.path = null;
    state.who = null;
    return;
  }
  state.visitId = newId();
  state.path = pathname;
  state.who = session.who;
  onInput(); // navigating is interaction
  send("view");
};

/** Test helper: back to a fresh page load. */
export const resetActivityTracking = (): void => {
  if (typeof window !== "undefined") {
    INPUT_EVENTS.forEach((e) => window.removeEventListener(e, onInput));
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", closeVisit);
  }
  if (state.timer) clearInterval(state.timer);
  Object.assign(state, { started: false, visitId: null, path: null, who: null, lastInputAt: 0, timer: null });
};
