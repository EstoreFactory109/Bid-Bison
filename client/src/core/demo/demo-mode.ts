/**
 * Demo mode — the whole app rendered from fixtures instead of an account.
 *
 * WHY THIS IS NOT A WRAPPER EACH SCREEN OPTS INTO
 *
 * The first version of this lived beside one feature: a module exporting apiGet/apiPost that
 * components imported INSTEAD of httpClient. That cannot be made safe at the scale of this
 * app. 110 files make requests, 89 of them through MakeApiCall, and an opt-in wrapper is only
 * as good as every author remembering it — one forgotten import puts a real figure from a
 * real account on a screen labelled "demo data", which is the one outcome this must never
 * produce. Worse, the failure is silent and looks like success.
 *
 * So the gate sits where every request already passes: `httpClient.request`, which
 * MakeApiCall also delegates to. In demo mode NOTHING reaches the network. A path with a
 * fixture is answered from it; a path without one is answered with a failure that says so.
 * Default-deny, not default-allow — a screen nobody has written fixtures for looks broken,
 * which is the correct and visible outcome, rather than quietly showing the truth next to
 * fiction.
 *
 * WRITES ARE REFUSED, ALWAYS. Not "no fixture registered", but a stated refusal, so a seller
 * who finds the flag can press every button on the page and change nothing. That property is
 * what makes gating this to admins unnecessary — and gating it would cost more than it buys,
 * because support could then not reproduce what a seller reports.
 *
 * SCENARIOS, not one dataset. This product's hardest screens are the ones a new account sees:
 * connected but no data yet, data but not enough to compare, one feature on and two off.
 * `?demo=new` is as important as `?demo=1`, and a fixture set that only shows the happy path
 * is how an empty state ships without anyone having looked at it.
 *
 * FIXTURES ARE TYPED AGAINST THE API'S OWN TYPES wherever those exist. A fixture that drifts
 * from the response it imitates is worse than none: it demonstrates a screen that cannot
 * happen. Typing them is what makes a backend shape change break the build instead of the
 * demo.
 */

export type DemoScenario = "full" | "new" | "empty";

/** How a fixture answers: the same envelope `httpClient.request` returns. */
export interface DemoResult<T = unknown> {
  status: boolean;
  data?: T;
  message?: string;
}

export interface DemoRequest {
  /** Path as the caller wrote it, without the base URL and without a leading slash. */
  path: string;
  method: "get" | "post" | "put" | "patch" | "delete";
  params?: Record<string, unknown>;
  body?: unknown;
  scenario: DemoScenario;
}

export type DemoHandler = (req: DemoRequest) => DemoResult | undefined;

interface Registration {
  /** Matched against the path only; the method is checked separately. */
  match: RegExp;
  methods?: Array<DemoRequest["method"]>;
  handler: DemoHandler;
  /** The feature that owns it, for the "no fixture" message and for debugging. */
  owner: string;
}

const registry: Registration[] = [];

/**
 * Registers one feature's fixtures.
 *
 * Called from the feature's own demo module, which is side-effect imported once from
 * `core/demo/fixtures.ts`. Keeping the list in one file is deliberate: a fixture module that
 * is never imported registers nothing, and the screen then looks broken in demo mode with no
 * clue why. One import list is a thing that can be reviewed.
 */
export function registerDemo(owner: string, entries: Array<Omit<Registration, "owner">>): void {
  for (const e of entries) registry.push({ ...e, owner });
}

// ── the flag ─────────────────────────────────────────────────────────────────

const STORAGE_KEY = "demo_mode_scenario";

/**
 * Read once per page load, from the address, and remembered for the tab.
 *
 * Remembered because the flag would otherwise be lost the moment the seller navigates, and a
 * demo you have to re-trigger on every screen is not a demo of an application. Held in
 * sessionStorage rather than localStorage so closing the tab ends it — a mode that survives
 * into tomorrow's session is one someone forgets they are in.
 */
function readScenario(): DemoScenario | null {
  let fromUrl: string | null = null;
  try {
    fromUrl = new URLSearchParams(window.location.search).get("demo");
  } catch { /* non-browser context */ }

  if (fromUrl != null) {
    // `?demo=0` is the way out, and it must also clear what was remembered — otherwise the
    // only escape from demo mode is closing the tab.
    const next = fromUrl === "0" || fromUrl === "" ? null : normalizeScenario(fromUrl);
    try {
      if (next) sessionStorage.setItem(STORAGE_KEY, next);
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch { /* private window — the URL still governs this page */ }
    return next;
  }

  try {
    return normalizeScenario(sessionStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

function normalizeScenario(raw: string | null): DemoScenario | null {
  if (!raw) return null;
  // `?demo=1` is the shorthand everyone types; it means the fullest dataset.
  if (raw === "1" || raw === "true" || raw === "full") return "full";
  if (raw === "new" || raw === "empty") return raw;
  return null;
}

let cached: DemoScenario | null | undefined;

/** The active scenario, or null when demo mode is off. */
export function demoScenario(): DemoScenario | null {
  if (cached === undefined) cached = readScenario();
  return cached;
}

export const isDemoMode = (): boolean => demoScenario() !== null;

/** Tests and the dev console; nothing in the app calls this. */
export function __setDemoScenario(s: DemoScenario | null): void {
  cached = s;
}

/**
 * Leaves demo mode and reloads.
 *
 * The scenario is read once per page load and cached, so clearing the stored flag is not
 * enough on its own — the reload is what makes the next request go to the network again.
 * Doing it here, in the one control that offers an exit, is better than re-reading the flag
 * on every request for a case that happens once.
 */
export function exitDemoMode(): void {
  try { sessionStorage.removeItem(STORAGE_KEY); } catch { /* private window */ }
  cached = null;
  try {
    const url = new URL(window.location.href);
    url.searchParams.delete("demo");
    window.location.replace(url.toString());
  } catch {
    window.location.reload();
  }
}

// ── the gate ─────────────────────────────────────────────────────────────────

const WRITE_METHODS = new Set(["post", "put", "patch", "delete"]);

export const DEMO_WRITE_MESSAGE =
  "Demo mode — nothing was changed. Remove ?demo=1 from the address to use your own account.";

/**
 * Answers a request from the fixtures, or explains why it cannot.
 *
 * Returns undefined ONLY when demo mode is off, which is the single case where the caller
 * should go to the network. Every other outcome — a fixture, a refusal, a miss — is a result.
 */
export function demoIntercept(req: {
  path: string;
  method: string;
  params?: Record<string, unknown>;
  body?: unknown;
}): DemoResult | undefined {
  const scenario = demoScenario();
  if (!scenario) return undefined;

  const method = String(req.method || "get").toLowerCase() as DemoRequest["method"];

  // Refused before any fixture is consulted. A fixture that accidentally answered a POST with
  // a success would make the page claim something was saved.
  if (WRITE_METHODS.has(method)) {
    return { status: false, message: DEMO_WRITE_MESSAGE };
  }

  const path = normalizePath(req.path);
  const full: DemoRequest = { path, method, params: req.params, body: req.body, scenario };

  for (const entry of registry) {
    if (entry.methods && !entry.methods.includes(method)) continue;
    if (!entry.match.test(path)) continue;
    const answer = entry.handler(full);
    // A handler may decline — a scenario with nothing to say for this path — and the next
    // registration gets a turn.
    if (answer) return answer;
  }

  return {
    status: false,
    message: `Demo mode — no sample data for "${path}". This screen has not been given fixtures yet.`,
  };
}

/** Strips a leading slash and any query string the caller baked into the url. */
function normalizePath(raw: string): string {
  const noQuery = String(raw).split("?")[0] ?? "";
  return noQuery.replace(/^\/+/, "");
}

/** Convenience for fixture modules: the envelope a controller's `{ data }` becomes. */
export const demoOk = <T>(payload: T): DemoResult<{ data: T }> => ({
  status: true,
  data: { data: payload },
  message: "",
});
