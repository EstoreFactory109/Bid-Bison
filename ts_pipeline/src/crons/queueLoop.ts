/**
 * The queue loop (PIPELINE_MODE=loop): report requests and downloads without cron cycles.
 *
 * Every user with pending report work sits in one queue with the time it is due next. Worker
 * slots (PIPELINE_WORKERS x USERS_PER_WORKER) run all the time: a free slot takes the due user
 * that has waited longest, and in one visit
 *   1. checks the reports Amazon is building whose check is due (all at once) and downloads
 *      and saves the ready ones (one at a time: the savers' transactions share the user's
 *      connection);
 *   2. requests new reports to fill each Ads profile's window (ADV_REPORTS_PER_PROFILE in
 *      flight), all at once; SP reports go one at a time under the existing SP limiter;
 *   3. puts the user back in the queue, due again in a minute, or drops it when nothing is
 *      pending.
 * A slow user only holds its own slot. An Ads profile Amazon throttles (429) waits on its
 * own (1 minute, doubling to 15). Every per-event rule (errors, 425 adoption, SP refusals,
 * profile access, NO_DATA, retries) is the cron path's own: requestEvent / downloadEvent.
 */
import mysql from 'mysql2/promise';
import { connectUserDb } from '../db/userDb';
import { getMasterPool } from '../db/masterDb';
import {
  getUsersWithPendingReports, updateMasterPendingReports, resetStuckEvents,
  getPhase1Events, getDistinctPendingProfiles, countInFlightByProfile, getDueInFlightEvents, getNewestAdvDays,
  getPendingCount, getWorkableCount, getAdvCredentials, setEventPending, getEventsByReportId, CHECK_MIN_SECONDS,
} from '../db/queries';
import { getAdvReportStatus } from '../api/advApi';
import { SP_REPORT, ADVERTISING_REPORT, EventRow, ParsedEventDetails } from '../types';
import { logger } from '../utils/logger';
import { sleep } from '../utils/retry';
import { closeQuietly } from '../utils/sql';
import { Semaphore, mapLimited } from '../utils/semaphore';
import { UserQueue, ProfileBackoff, QueueUser } from '../utils/userQueue';
import { isEsfLinked } from '../utils/esfLinked';
import { userIdList, multiDayEnabledFor, planAdvChunks, multiDayLog, ADV_MAX_REPORT_DAYS } from '../utils/advMultiDay';
import { requestEvent, spAccessStore, RequestCtx } from './reportRequester';
import { downloadEvent, runAfterEvents, AfterEvents, newDownloadTally, onePerReport, type DownloadTally } from './reportDownloader';

const num = (v: string | undefined, d: number, min = 1): number => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min ? Math.floor(n) : d;
};

export interface LoopConfig {
  workers: number;
  usersPerWorker: number;
  /** Ads reports in flight per profile. */
  advWindow: number;
  /** Ads requests sent at once per profile. */
  advParallelPerProfile: number;
  /** Amazon calls in flight across all users. */
  maxAmazonCalls: number;
  /** SP reports requested per visit (one at a time, under the SP limiter). */
  spPerVisit: number;
  /** Status checks per visit (Ads and SP each). */
  checksPerVisit: number;
  /**
   * Ready Ads reports downloaded and saved per visit; the rest wait for the next visit (they
   * stay due). Saves run one at a time, so this keeps a visit short and the user's next
   * requests from waiting behind a long run of saves.
   */
  downloadsPerVisit: number;
  refreshMs: number;
  /** How long a slot sleeps at most when no user is due. */
  idleMs: number;
  /** Stuck IN_PROGRESS reset, per user, at most this often. */
  watchdogMs: number;
  /** Only these users (PIPELINE_USER_IDS, comma-separated); null = everyone. For a pilot or a local test. */
  onlyUserIds: Set<number> | null;
}

export { userIdList };

export function loopConfig(env: Record<string, string | undefined> = process.env): LoopConfig {
  return {
    workers:               num(env.PIPELINE_WORKERS, 10),
    usersPerWorker:        num(env.USERS_PER_WORKER, 5),
    advWindow:             num(env.ADV_REPORTS_PER_PROFILE, 30),
    advParallelPerProfile: num(env.ADV_PARALLEL_PER_PROFILE, 10),
    maxAmazonCalls:        num(env.MAX_PARALLEL_AMAZON_CALLS, 200),
    spPerVisit:            num(env.MAX_SP_EVENTS_PER_USER_REQUESTER, 10),
    checksPerVisit:        num(env.CHECKS_PER_VISIT, 100),
    downloadsPerVisit:     num(env.DOWNLOADS_PER_VISIT, 20),
    refreshMs:             num(env.QUEUE_REFRESH_SECONDS, 60) * 1000,
    idleMs:                num(env.QUEUE_IDLE_SECONDS, 5) * 1000,
    watchdogMs:            num(env.STUCK_CHECK_MINUTES, 10) * 60_000,
    onlyUserIds:           userIdList(env.PIPELINE_USER_IDS),
  };
}

/** Counts for the once-a-minute log line. */
/**
 * One minute's numbers. `downloaded` = reports finished (saved + Amazon had no data);
 * `notReady` = handed to the downloader but still being built; `downloadFailed` = failed there.
 */
interface Stats {
  visits: number; requested: number; checked: number; downloaded: number; saved: number; noData: number;
  notReady: number; downloadFailed: number; throttled: number; failedVisits: number;
}
const newStats = (): Stats => ({
  visits: 0, requested: 0, checked: 0, downloaded: 0, saved: 0, noData: 0, notReady: 0, downloadFailed: 0, throttled: 0, failedVisits: 0,
});

/** Adds one visit's download results to the minute's stats. */
function addTally(st: Stats, t: DownloadTally): void {
  st.saved += t.saved;
  st.noData += t.no_data;
  st.downloaded += t.saved + t.no_data;
  st.notReady += t.not_ready;
  st.downloadFailed += t.failed;
}

interface Shared {
  cfg: LoopConfig;
  amazon: Semaphore;
  backoff: ProfileBackoff;
  lastWatchdog: Map<number, number>;
  /** The pending count last written to the master row, so it is written only when it moves. */
  lastPending: Map<number, number>;
  stats: Stats;
}

/**
 * What one visit left: pending events (0 = nothing left), events still workable (0 with
 * pending > 0 = only events nothing will pick up: back in IDLE_RECHECK_MS, not every minute),
 * and whether ready reports were left for a quick return.
 */
export interface VisitResult { pending: number; workable: number; moreReady: boolean }

/** A user with pending events of which none is workable is looked at again after this. */
export const IDLE_RECHECK_MS = 10 * 60_000;

/** How soon a user comes back when ready reports were left over by the download cap. */
export const MORE_READY_RETURN_MS = 5_000;
/** Same limits as cron mode's hang guard (index.ts). */
const MAX_VISIT_MS = (Number(process.env.CRON_MAX_RUN_MINUTES) || 60) * 60_000;
const HUNG_EXIT_MS = (Number(process.env.CRON_HUNG_EXIT_MINUTES) || 360) * 60_000;

/** One visit of one user. */
export async function visitUser(user: QueueUser, s: Shared): Promise<VisitResult> {
  const conn = await connectUserDb(
    user.hostname || process.env.DB_HOST || '',
    user.username || process.env.DB_USER || '',
    user.password || process.env.DB_PASSWORD || '',
    user.db_name,
  );
  try {
    const now = Date.now();
    if (now - (s.lastWatchdog.get(user.id) ?? 0) >= s.cfg.watchdogMs) {
      s.lastWatchdog.set(user.id, now);
      const reset = await resetStuckEvents(conn, undefined, Number(process.env.STUCK_THRESHOLD_MINUTES ?? 30));
      if (reset > 0) logger.warn('Reset stuck events', { userId: user.id, action: 'watchdog', count: reset });
    }

    const moreReady = await downloadDue(conn, user.id, s);
    await requestNew(conn, user.id, s);

    const pending = await getPendingCount(conn);
    const workable = pending > 0 ? await getWorkableCount(conn) : 0;
    // Written when it moves, not every visit (a visit is every minute; the cron wrote every 5).
    if (s.lastPending.get(user.id) !== pending) {
      await updateMasterPendingReports(getMasterPool(), user.id, pending);
      s.lastPending.set(user.id, pending);
    }
    return { pending, workable, moreReady };
  } finally {
    await closeQuietly(conn);
  }
}

/** Step 1: check the due reports and download the ready ones. True when ready ones were left for the next visit. */
async function downloadDue(conn: mysql.Connection, userId: number, s: Shared): Promise<boolean> {
  const afterEvents: AfterEvents = [];
  const tally = newDownloadTally();

  // SP: one at a time, as the cron does (the SP limiter paces getReport / getReportDocument).
  const spDue = await getDueInFlightEvents(conn, SP_REPORT, s.cfg.spPerVisit);
  for (const event of spDue) {
    s.stats.checked++;
    const outcome = await s.amazon.run(() => downloadEvent(conn, userId, SP_REPORT, event, afterEvents, tally));
    if (outcome === 'stop') break;
  }

  // Ads: ask Amazon about every due report at once (HTTP only), then download and save the
  // ready ones one at a time through the cron's own handler.
  // One check per report: a multi-day report's day events share its report_id. The limit counts
  // reports (onePerReport in SQL for multi-day users; onePerReport here as well, a no-op otherwise).
  const advDue = onePerReport(await getDueInFlightEvents(conn, ADVERTISING_REPORT, s.cfg.checksPerVisit, undefined, { onePerReport: multiDayEnabledFor(userId) }));
  let leftOver = false;
  if (advDue.length) {
    const creds = new Map<string, Awaited<ReturnType<typeof getAdvCredentials>>>();
    for (const e of advDue) {
      const key = `${e.marketplace_id}|${e.profile_id ?? ''}`;
      if (!creds.has(key)) creds.set(key, await getAdvCredentials(conn, e.marketplace_id, e.profile_id).catch(() => null));
    }
    const peeks = await mapLimited(advDue, s.cfg.advParallelPerProfile * 2, (e) => s.amazon.run(async () => {
      const c = creds.get(`${e.marketplace_id}|${e.profile_id ?? ''}`);
      const details = JSON.parse(e.event_details || '{}') as ParsedEventDetails;
      if (!c || !details.report_id) return 'handle' as const;
      try {
        const st = await getAdvReportStatus(c, details.report_id);
        return st.status === 'PENDING' || st.status === 'PROCESSING' ? 'building' as const : 'handle' as const;
      } catch (err) {
        // A definite answer about the report (404: Amazon has no such report, other 4xx) goes to
        // the handler, which decides (a 404 is requested again). Holding these as "building" kept
        // them in the profile's window for good: 30 of 30 slots on two accounts (26 Nov 2026).
        const code = (err as { response?: { status?: number } })?.response?.status;
        if (typeof code === 'number' && code >= 400 && code < 500 && code !== 429) return 'handle' as const;
        // The CHECK failed (a 429 on the status call, a timeout, a 5xx), not the report: it is
        // looked at again on a later visit. Handing it to the downloader failed reports still building.
        logger.warn('Ads report status check failed, checked again later', { userId, eventId: e.id, error: String(err) });
        return 'building' as const;
      }
    }));
    s.stats.checked += advDue.length;
    const ready: EventRow[] = [];
    for (let i = 0; i < advDue.length; i++) {
      const p = peeks[i];
      // Still building: put the check off (updated_at moves on), no retry spent. A multi-day
      // report puts off every day event it covers, so the others are not checked again now.
      if (p === 'building') await setEventPending(conn, await reportEventIds(conn, advDue[i]!)).catch(() => undefined);
      // Ready, failed on Amazon, or the peek itself failed: the handler decides and records it.
      else ready.push(advDue[i]!);
    }
    leftOver = ready.length > s.cfg.downloadsPerVisit;
    for (const event of ready.slice(0, s.cfg.downloadsPerVisit)) {
      await s.amazon.run(() => downloadEvent(conn, userId, ADVERTISING_REPORT, event, afterEvents, tally));
    }
  }

  addTally(s.stats, tally);
  await runAfterEvents(afterEvents, userId);
  return leftOver;
}

/** Most pending day events read per profile and visit when packing multi-day reports. */
const MULTI_DAY_FETCH_CAP = 2000;

/**
 * The events a status write covers: every open day event of a multi-day report (they share its
 * report_id), or just this one. Falls back to this one when they cannot be read.
 */
async function reportEventIds(conn: mysql.Connection, e: EventRow): Promise<number | number[]> {
  let d: ParsedEventDetails;
  try { d = JSON.parse(e.event_details || '{}'); } catch { return e.id; }
  if (!d.range_start || !d.range_end || !d.report_id) return e.id;
  const ids = (await getEventsByReportId(conn, {
    reportId: d.report_id, eventName: e.event_name, profileId: e.profile_id, rangeStart: d.range_start, rangeEnd: d.range_end,
  }).catch(() => [])).map((m) => m.id);
  return ids.length ? ids : e.id;
}

/** Step 2: request new reports, filling each profile's window. */
async function requestNew(conn: mysql.Connection, userId: number, s: Shared): Promise<void> {
  const access = spAccessStore(conn, userId);
  const ctxFor = (): RequestCtx => ({
    conn, userId, ...access,
    throttledProfiles: new Set(), refusedSpReports: new Set(), throttledSpReportTypes: new Set(), requested: 0,
  });

  // SP: one at a time with the cron's gap; the SP limiter holds back what the quota cannot take.
  const spEvents = await getPhase1Events(conn, SP_REPORT, s.cfg.spPerVisit, undefined, await isEsfLinked(userId));
  if (spEvents.length) {
    const ctx = ctxFor();
    for (const event of spEvents) {
      const outcome = await s.amazon.run(() => requestEvent(ctx, SP_REPORT, event));
      if (outcome === 'stop') break;
      if (outcome === 'requested') await sleep(2000);
    }
    s.stats.requested += ctx.requested;
  }

  // Ads: per profile, as many as its window has room for, all at once.
  const profiles = await getDistinctPendingProfiles(conn, ADVERTISING_REPORT);
  if (!profiles.length) return;
  const inFlight = await countInFlightByProfile(conn, ADVERTISING_REPORT);
  const multiDay = multiDayEnabledFor(userId);
  const now = Date.now();
  // allSettled: one profile's error must not end the visit (and close the connection) while the
  // other profiles' requests are still using it.
  const results = await Promise.allSettled(profiles.map(async (profileId) => {
    if (s.backoff.waiting(profileId, now)) return;
    const room = s.cfg.advWindow - (inFlight.get(profileId) ?? 0);
    if (room <= 0) return;
    const ctx = ctxFor();
    if (multiDay) {
      // Multi-day reports (utils/advMultiDay.ts): `room` counts reports, each up to 32 days.
      const pending = await getPhase1Events(conn, ADVERTISING_REPORT, Math.min(room * ADV_MAX_REPORT_DAYS, MULTI_DAY_FETCH_CAP), profileId);
      // Fails open: without it the newest pending day goes alone, as before.
      const newestDays = await getNewestAdvDays(conn, profileId).catch((err) => {
        logger.warn('Multi-day: newest days unreadable, planning without them', { userId, profileId, error: String(err) });
        return undefined;
      });
      const chunks = planAdvChunks(pending, { today: new Date().toISOString().slice(0, 10), limit: room, newestDays });
      if (!chunks.length) return;
      logger.info('Multi-day reports planned', {
        ...multiDayLog('plan'), userId, profileId, pendingDays: pending.length, reports: chunks.length,
        days: chunks.reduce((n, c) => n + c.events.length, 0), room,
      });
      await mapLimited(chunks, s.cfg.advParallelPerProfile, (c) => s.amazon.run(() => requestEvent(ctx, ADVERTISING_REPORT, c.events[0]!, c.events)));
    } else {
      const events = await getPhase1Events(conn, ADVERTISING_REPORT, room, profileId);
      if (!events.length) return;
      await mapLimited(events, s.cfg.advParallelPerProfile, (e) => s.amazon.run(() => requestEvent(ctx, ADVERTISING_REPORT, e)));
    }
    s.stats.requested += ctx.requested;
    if (ctx.throttledProfiles.has(profileId)) {
      s.backoff.throttled(profileId, Date.now());
      s.stats.throttled++;
      logger.warn('Ads profile throttled (429), it waits before its next requests', { userId, profileId });
    } else if (ctx.requested > 0) {
      s.backoff.ok(profileId);
    }
  }));
  const failed = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
  if (failed) throw failed.reason;
}

export interface QueueLoopHandle {
  stop(): Promise<void>;
}

/** Starts the refresher, the worker slots and the stats line. */
export function startQueueLoop(cfg: LoopConfig = loopConfig()): QueueLoopHandle {
  const queue = new UserQueue();
  const shared: Shared = {
    cfg, amazon: new Semaphore(cfg.maxAmazonCalls), backoff: new ProfileBackoff(),
    lastWatchdog: new Map(), lastPending: new Map(), stats: newStats(),
  };
  // When each busy slot took its user, for the hang guard below.
  const busySince = new Map<number, { userId: number; at: number }>();
  let stopping = false;
  let wake: () => void = () => undefined;
  const nap = (ms: number) => new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms);
    wake = () => { clearTimeout(t); resolve(); };
  });

  const refresh = async (): Promise<void> => {
    try {
      const users = await getUsersWithPendingReports(getMasterPool());
      queue.refresh(cfg.onlyUserIds ? users.filter((u) => cfg.onlyUserIds!.has(u.id)) : users, Date.now());
    } catch (err) {
      logger.error('Queue refresh failed', { error: String(err) });
    }
  };

  const refresher = (async () => {
    while (!stopping) {
      await refresh();
      await nap(cfg.refreshMs);
    }
  })();

  const slotCount = cfg.workers * cfg.usersPerWorker;
  const slots = Array.from({ length: slotCount }, async (_, slot) => {
    while (!stopping) {
      const user = queue.take(Date.now());
      if (!user) {
        const wait = queue.msUntilNextDue(Date.now());
        await sleep(Math.min(cfg.idleMs, wait === null ? cfg.idleMs : Math.max(250, wait)));
        continue;
      }
      const started = Date.now();
      busySince.set(slot, { userId: user.id, at: started });
      try {
        const { pending, workable, moreReady } = await visitUser(user, shared);
        shared.stats.visits++;
        const next = moreReady ? MORE_READY_RETURN_MS : workable > 0 ? CHECK_MIN_SECONDS * 1000 : IDLE_RECHECK_MS;
        queue.release(user.id, Date.now() + next, pending === 0);
        const took = Date.now() - started;
        if (took > 5 * 60_000) logger.warn('Slow queue visit', { userId: user.id, slot, ms: took });
      } catch (err) {
        shared.stats.failedVisits++;
        logger.error('Queue visit failed', { userId: user.id, slot, error: String(err) });
        queue.release(user.id, Date.now() + CHECK_MIN_SECONDS * 1000);
      } finally {
        busySince.delete(slot);
      }
    }
  });

  const statsTimer = setInterval(() => {
    // Hang guard, as in cron mode (CRON_MAX_RUN_MINUTES / CRON_HUNG_EXIT_MINUTES): a visit whose
    // await never settles holds its slot for ever and that user is never visited again. Logged
    // while it lasts; past the exit limit the process exits so Docker restarts it.
    const now = Date.now();
    for (const [slot, b] of busySince) {
      const ms = now - b.at;
      if (ms >= HUNG_EXIT_MS) {
        logger.error('Queue visit hung, exiting so the container restarts', { slot, userId: b.userId, ms });
        process.exit(1);
      }
      if (ms >= MAX_VISIT_MS) logger.warn('Queue visit running long, possibly hung', { slot, userId: b.userId, ms });
    }
    const st = shared.stats;
    logger.info('Queue loop', {
      action: 'queue_stats', users: queue.size, busy: queue.busyCount, amazonInFlight: shared.amazon.inUse,
      ...st,
    });
    shared.stats = newStats();
  }, 60_000);

  logger.info('Queue loop started', { action: 'queue_start', ...cfg, slots: slotCount });

  return {
    async stop() {
      stopping = true;
      wake();
      clearInterval(statsTimer);
      await Promise.all([refresher, ...slots]);
      logger.info('Queue loop stopped', { action: 'queue_stop' });
    },
  };
}
