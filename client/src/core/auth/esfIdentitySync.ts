import { getAuthToken, clearSession } from "./tokenStorage";
import { exchangeEsfSession, goToEsfSignIn, isEsfLoginEnabled, isEsfSession } from "./esfSession";

/**
 * One person everywhere. The browser holds ONE eStore Factory login (the `esf_at` cookie on the parent domain); Bid Bison keeps
 * its own short session next to it. When someone signs in as somebody else on eStore Factory (another tab, another app), or
 * signs out there, this tab must follow instead of carrying on as the old person (e.g. a super admin still inside a seller's
 * account while eStore Factory now says "Rohit").
 *
 * So, while the tab is open, whenever it comes back into view (and once on start): ask eStore Factory who is signed in and
 * compare it with whoever this Bid Bison session belongs to. Staff inside an account count as themselves (the token's `imp`
 * claim), an agency inside a client as the agency, so "Login as user" and an agency's client view keep working. Only sessions
 * that came from eStore Factory are checked; Bid Bison's own password logins (staff) are left alone.
 */

type Claims = { id?: unknown; imp?: unknown };

function claimsOf(token: string | null | undefined): Claims | null {
  const part = token?.split(".")[1];
  if (!part) return null;
  try {
    return JSON.parse(atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="))) as Claims;
  } catch {
    return null;
  }
}

const asId = (v: unknown): string | null => (v === undefined || v === null || String(v) === "" ? null : String(v));

/** Whose session this tab really is: the agency behind a client view, the staff member behind "Login as user", else the user. */
export function sessionOwnerId(): string | null {
  try {
    const parent = JSON.parse(localStorage.getItem("agency_parent_data") || "null");
    const agency = parent && (typeof parent.user_data === "string" ? JSON.parse(parent.user_data) : parent.user_data);
    if (asId(agency?.id)) return asId(agency.id);
  } catch {
    /* not an agency client view */
  }
  const claims = claimsOf(getAuthToken().token);
  if (asId(claims?.imp)) return asId(claims!.imp);
  try {
    const user = JSON.parse(localStorage.getItem("user_data") || "null");
    if (asId(user?.id)) return asId(user.id);
  } catch {
    /* fall through */
  }
  return asId(claims?.id);
}

/** Start over as whoever eStore Factory has signed in: the sign-in page trades the cookie and opens their home page. */
function restartAsEsfPerson(): void {
  clearSession();
  window.location.assign("/sign-in");
}

let checking = false;
let lastCheck = 0;
const MIN_GAP_MS = 4000;

/** One comparison; exported for tests. Resolves to what it did. */
export async function checkEsfIdentity(): Promise<"skipped" | "same" | "switched" | "signed-out" | "unknown"> {
  if (!isEsfLoginEnabled() || !isEsfSession() || !getAuthToken().token) return "skipped";
  const owner = sessionOwnerId();
  if (!owner) return "skipped";
  const result = await exchangeEsfSession();
  if (result.ok) {
    if (asId(result.user_data?.["id"]) === owner) return "same";
    restartAsEsfPerson();
    return "switched";
  }
  if (result.status === 401) {
    // Signed out of eStore Factory: signed out here too.
    clearSession();
    goToEsfSignIn();
    return "signed-out";
  }
  if (result.status === 403 || result.status === 404) {
    // eStore Factory has signed in someone with no Bid Bison account (yet): this tab's session is not theirs.
    restartAsEsfPerson();
    return "switched";
  }
  return "unknown"; // eStore Factory could not be reached: keep going, ask again next time
}

function maybeCheck(): void {
  if (checking || document.visibilityState !== "visible" || Date.now() - lastCheck < MIN_GAP_MS) return;
  checking = true;
  lastCheck = Date.now();
  checkEsfIdentity().catch(() => "unknown").finally(() => { checking = false; });
}

/** Call once when the app starts; returns a function that stops it. */
export function startEsfIdentitySync(): () => void {
  if (!isEsfLoginEnabled()) return () => {};
  maybeCheck();
  document.addEventListener("visibilitychange", maybeCheck);
  window.addEventListener("focus", maybeCheck);
  return () => {
    document.removeEventListener("visibilitychange", maybeCheck);
    window.removeEventListener("focus", maybeCheck);
  };
}
