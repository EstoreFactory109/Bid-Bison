/**
 * Activity monitoring (admin "User Activity" page): who is using Bid Bison now, when each
 * customer was last active, and which pages they opened, for how long.
 *
 *   recordPing   one call per page open and per heartbeat (every ~30 s while someone is really
 *                there: tab visible, input in the last 5 minutes; see client
 *                core/tracking/activity.ts). Upserts the visit; moves the account's own
 *                "last seen" (user_activity_status) for owner visits only.
 *   overview     customers active now (last 2 minutes) and recently.
 *   timeline     one account's visits, grouped by sitting, with time on each page.
 *
 * Who is driving the session (`actor`):
 *   admin            an admin's "Login as user" token (`imp`, role admin)
 *   account_manager  an account manager inside an assigned account (`imp`, role account_manager)
 *   agency           an agency logged into its client (the client token carries no `imp`, so the
 *                    browser says so; checked against agency_seller_mapping. The hint can only
 *                    make a visit NOT count as the customer's, so it needs no stronger proof)
 *   owner            the customer themself
 * Only `owner` visits count as the customer being active. Staff and agency visits are kept,
 * labelled, and shown dashed in the timeline.
 *
 * Kept apart from users.last_active_at on purpose: that is the login stamp the lifecycle
 * emails read ("connected but inactive"), and this must not change when they fire.
 */
import { userActivityRepository, type ActorKind, type PageViewRow } from '../repositories/user-activity.repository.js';
import { isTrackedPath, normaliseActivityPath, pageLabel } from '../utils/activity-pages.util.js';
import { TtlCache } from '../utils/memory-cache.util.js';
import { normaliseSearch } from '../utils/search-text.util.js';

export const ACTIVE_WINDOW_SEC = 2 * 60;
export const STATUS_THROTTLE_SEC = 60;
export const USER_ACTIVITY_RETENTION_DAYS = 90;
const DAY_SEC = 86_400;
const ID_PATTERN = /^[A-Za-z0-9_-]{8,64}$/;
const CUSTOMER_TYPES = new Set([2, 3, 4]);
const MAX_TIMELINE_VISITS = 3000;
const DELETE_CHUNK = 5_000;
const MAX_DELETE_CHUNKS = 200;

export const SINCE_SEC: Record<string, number> = {
  '1h': 3600,
  '24h': DAY_SEC,
  '7d': 7 * DAY_SEC,
  '30d': 30 * DAY_SEC,
};

export const isActivityTrackingEnabled = (): boolean =>
  String(process.env['ACTIVITY_TRACKING_ENABLED'] ?? '').toLowerCase() !== 'false';

const nowSec = () => Math.floor(Date.now() / 1000);
const secondsBetween = (from: number, to: number) => Math.max(0, Number(to) - Number(from));

// A ping comes every 30 s per open tab: the two lookups it needs are cached per process.
const userTypeCache = new TtlCache<number | null>({ ttlMs: 10 * 60_000, maxEntries: 5000 });
const agencyCache = new TtlCache<boolean>({ ttlMs: 10 * 60_000, maxEntries: 5000 });

export interface PingInput {
  userId: string | number | undefined;
  impersonatorId?: string;
  impersonatorRole?: 'admin' | 'account_manager';
  type?: unknown;
  visitId?: unknown;
  activityId?: unknown;
  path?: unknown;
  via?: unknown;
  agencyId?: unknown;
  now?: number;
}

/** Who made the visit (see the header comment). */
export async function classifyActor(p: PingInput, userId: number): Promise<{ kind: ActorKind; id: number | null }> {
  if (p.impersonatorId) {
    const id = Number(p.impersonatorId);
    return { kind: p.impersonatorRole === 'account_manager' ? 'account_manager' : 'admin', id: Number.isFinite(id) ? id : null };
  }
  if (p.via === 'agency') {
    const agencyId = Number(p.agencyId);
    const ok = Number.isInteger(agencyId) && agencyId > 0 && agencyId !== userId
      && await agencyCache.getOrLoad(`${agencyId}:${userId}`, () => userActivityRepository.isAgencyOf(agencyId, userId));
    return { kind: 'agency', id: ok ? agencyId : null };
  }
  return { kind: 'owner', id: null };
}

export type PingResult = { recorded: true } | { recorded: false; reason: string };

export async function recordPing(p: PingInput): Promise<PingResult> {
  if (!isActivityTrackingEnabled()) return { recorded: false, reason: 'disabled' };
  const userId = Number(p.userId);
  if (!Number.isInteger(userId) || userId <= 0) return { recorded: false, reason: 'user' };
  const visitId = String(p.visitId ?? '');
  const activityId = String(p.activityId ?? '');
  if (!ID_PATTERN.test(visitId) || !ID_PATTERN.test(activityId)) return { recorded: false, reason: 'ids' };
  const path = normaliseActivityPath(p.path);
  if (!isTrackedPath(path)) return { recorded: false, reason: 'page' };

  const userType = await userTypeCache.getOrLoad(String(userId), () => userActivityRepository.userType(userId));
  if (userType === null || !CUSTOMER_TYPES.has(userType)) return { recorded: false, reason: 'not_customer' };

  const actor = await classifyActor(p, userId);
  const now = p.now ?? nowSec();
  await userActivityRepository.upsertVisit({
    userId, visitId, activityId, path, label: pageLabel(path), now, actorKind: actor.kind, actorId: actor.id,
  });
  if (actor.kind === 'owner') {
    await userActivityRepository.touchStatus(userId, path, now, { force: p.type === 'view', throttleSec: STATUS_THROTTLE_SEC });
  }
  return { recorded: true };
}

/* ----------------------------------------------------------------- read -- */

const USER_TYPE_LABEL: Record<number, string> = { 2: 'Agency', 3: 'Seller', 4: 'Organization' };

export async function overview(q: { since?: string; search?: string; now?: number }) {
  const now = q.now ?? nowSec();
  const span = SINCE_SEC[q.since ?? ''] ?? SINCE_SEC['24h']!;
  const rows = await userActivityRepository.listActiveSince(now - span, {
    search: normaliseSearch(q.search) || undefined,
    limit: 500,
  });

  const activeIds = rows.filter((r) => now - Number(r.last_seen_at) <= ACTIVE_WINDOW_SEC).map((r) => Number(r.user_id));
  const live = await userActivityRepository.liveOwnerVisits(activeIds, now - ACTIVE_WINDOW_SEC);
  const currentOf = new Map<number, (typeof live)[number]>();
  for (const v of live) {
    const prev = currentOf.get(Number(v.user_id));
    if (!prev || Number(v.last_seen_at) > Number(prev.last_seen_at)) currentOf.set(Number(v.user_id), v);
  }

  const users = rows.map((r) => {
    const id = Number(r.user_id);
    const isActiveNow = now - Number(r.last_seen_at) <= ACTIVE_WINDOW_SEC;
    const visit = currentOf.get(id);
    return {
      user_id: id,
      name: r.name || r.email || `User ${id}`,
      email: r.email,
      brand: r.company_name || r.seller_name || (r.brand_names ? String(r.brand_names).split(' | ')[0] : null),
      user_type: USER_TYPE_LABEL[Number(r.user_type)] ?? null,
      last_active_at: Number(r.last_seen_at),
      is_active_now: isActiveNow,
      current_page: visit
        ? { label: visit.label || pageLabel(visit.path), path: visit.path, since: Number(visit.started_at), seconds: secondsBetween(visit.started_at, visit.last_seen_at) }
        : r.last_seen_path ? { label: pageLabel(r.last_seen_path), path: r.last_seen_path } : null,
    };
  });

  return {
    now,
    active_window_seconds: ACTIVE_WINDOW_SEC,
    active_now: users.filter((u) => u.is_active_now),
    recent: users.filter((u) => !u.is_active_now),
  };
}

export interface Sitting {
  activity_id: string;
  actor: { kind: ActorKind; name: string | null };
  started_at: number;
  ended_at: number;
  seconds: number;
  pages: Array<{ label: string; path: string; started_at: number; seconds: number }>;
}

/** Visits (newest first) → sittings (newest first), pages oldest first inside each. Pure. */
export function buildSittings(views: PageViewRow[], names: Map<number, string>): Sitting[] {
  const sittings: Sitting[] = [];
  const byKey = new Map<string, Sitting>();
  for (const v of views) {
    const key = `${v.activity_id}:${v.actor_kind}`;
    let s = byKey.get(key);
    if (!s) {
      s = {
        activity_id: v.activity_id,
        actor: { kind: v.actor_kind, name: v.actor_id != null ? names.get(Number(v.actor_id)) ?? null : null },
        started_at: Number(v.started_at),
        ended_at: Number(v.last_seen_at),
        seconds: 0,
        pages: [],
      };
      byKey.set(key, s);
      sittings.push(s);
    }
    const secs = secondsBetween(v.started_at, v.last_seen_at);
    s.pages.push({ label: v.label || pageLabel(v.path), path: v.path, started_at: Number(v.started_at), seconds: secs });
    s.seconds += secs;
    s.started_at = Math.min(s.started_at, Number(v.started_at));
    s.ended_at = Math.max(s.ended_at, Number(v.last_seen_at));
  }
  for (const s of sittings) s.pages.reverse();
  return sittings.sort((a, b) => b.started_at - a.started_at);
}

/** Seconds of the customer's own use that started within the last `spanSec`. Pure. */
export function ownerSecondsSince(views: PageViewRow[], now: number, spanSec: number): number {
  return views
    .filter((v) => v.actor_kind === 'owner' && Number(v.started_at) >= now - spanSec)
    .reduce((sum, v) => sum + secondsBetween(v.started_at, v.last_seen_at), 0);
}

export async function timeline(userIdRaw: string | number, q: { days?: unknown; now?: number }) {
  const userId = Number(userIdRaw);
  if (!Number.isInteger(userId) || userId <= 0) return null;
  const now = q.now ?? nowSec();
  const days = Math.min(USER_ACTIVITY_RETENTION_DAYS, Math.max(1, Math.floor(Number(q.days) || 7)));

  const [user, views] = await Promise.all([
    userActivityRepository.findUser(userId),
    userActivityRepository.listVisits(userId, now - days * DAY_SEC, MAX_TIMELINE_VISITS),
  ]);
  if (!user) return null;

  const actorIds = [...new Set(views.filter((v) => v.actor_id != null).map((v) => Number(v.actor_id)))];
  const names = await userActivityRepository.namesOf(actorIds);
  const lastActive = user.last_seen_at != null ? Number(user.last_seen_at) : null;

  return {
    user: { user_id: userId, name: user.name || user.email, email: user.email, last_active_at: lastActive },
    is_active_now: lastActive != null && now - lastActive <= ACTIVE_WINDOW_SEC,
    days,
    totals: {
      last_24h_seconds: ownerSecondsSince(views, now, DAY_SEC),
      last_7d_seconds: ownerSecondsSince(views, now, 7 * DAY_SEC),
    },
    sittings: buildSittings(views, names),
  };
}

/** Nightly: visits older than the retention window, in chunks. */
export async function purgeExpired(now = nowSec()): Promise<number> {
  const cutoff = now - USER_ACTIVITY_RETENTION_DAYS * DAY_SEC;
  let total = 0;
  for (let i = 0; i < MAX_DELETE_CHUNKS; i++) {
    const n = await userActivityRepository.deleteOlderThan(cutoff, DELETE_CHUNK);
    total += n;
    if (n < DELETE_CHUNK) break;
  }
  return total;
}

export const userActivityService = { recordPing, overview, timeline, purgeExpired };
