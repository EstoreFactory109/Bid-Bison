/**
 * Multi-day Ads reports: one Amazon report covers many day events of the same report type, so a
 * 30-day re-fetch is 2 requests instead of 30 (Nov 2026: ~630 reports per profile a day were
 * held back by Amazon's per-profile limit). Each day keeps its own event; only the request and
 * the download are shared. Pure rules here, no I/O, for the tests.
 *
 * Verified live on account 192 (Nov 2026): a 30-day SP targeting report gave, for every one of
 * its 30 days, exactly the rows, spend and clicks the 30 single-day reports had stored.
 */
import { EventRow, ParsedEventDetails } from '../types';
import { advRecordType } from '../crons/shared';

/**
 * Most days one report may cover. Amazon refuses a longer range with "startDate to endDate range
 * (44 days) must not exceed maximum range (31 days)", the range being endDate minus startDate,
 * so 32 calendar days (probed on account 192 for SP, SB and SD, Nov 2026).
 */
export const ADV_MAX_REPORT_DAYS = 32;

/**
 * Spread into every multi-day log line, so one search shows the whole flow:
 * `docker logs ts-pipeline 2>&1 | grep multi_day`. `step` says which part
 * (plan, request, adopt, retention, refused, transient, check, lost, amazon_failed, retry, split,
 * saved, save, no_creds).
 */
export const multiDayLog = (step: string): { tag: 'multi_day'; step: string } => ({ tag: 'multi_day', step });

const DAY_MS = 86_400_000;

/** "192, 593" -> {192, 593}; unset or empty -> null (everyone). */
export function userIdList(raw: string | undefined): Set<number> | null {
  const ids = String(raw ?? '').split(',').map((v) => Number(v.trim())).filter((n) => Number.isInteger(n) && n > 0);
  return ids.length ? new Set(ids) : null;
}

/**
 * Multi-day reports for this user: `ADV_MULTI_DAY_REPORTS=true`, and the user is in
 * `ADV_MULTI_DAY_USER_IDS` when that list is set (unset = everyone). Off = exactly the
 * one-report-per-day pipeline.
 */
export function multiDayEnabledFor(userId: number, env: Record<string, string | undefined> = process.env): boolean {
  if (String(env.ADV_MULTI_DAY_REPORTS ?? '').toLowerCase() !== 'true') return false;
  const only = userIdList(env.ADV_MULTI_DAY_USER_IDS);
  return !only || only.has(userId);
}

/** One Amazon request: the day events it covers and the range asked for. */
export interface AdvChunk {
  events: EventRow[];
  start: string;
  end: string;
}

interface Day { event: EventRow; day: string; order: number; single: boolean }

const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/** Everything that must be the same for days to share one report. */
function kindKey(e: EventRow, d: ParsedEventDetails): string {
  return [e.event_name, e.profile_id ?? '', e.marketplace_id, d.campaign_type ?? '', advRecordType(d)].join('|');
}

function parseDetails(e: EventRow): ParsedEventDetails | null {
  try { return JSON.parse(e.event_details || '{}') as ParsedEventDetails; } catch { return null; }
}

/**
 * Groups pending Ads day events into reports. Per report type (event name, profile, ad type,
 * record type):
 *  - the newest day gets a report of its own when it is recent (today minus `recentDays` UTC or
 *    later): a big report takes longer to build, and yesterday is what dashboards and the AI wait
 *    for. With `newestDays` (the newest day any event of that report name holds, getNewestAdvDays)
 *    only THAT day goes alone: once yesterday is done or in flight, the newest PENDING day is the
 *    day before, which is packed with the rest instead of costing a report of its own;
 *  - a day marked `single_day` (its multi-day report failed or was refused, requeueAsSingleDays)
 *    goes alone, so one bad day cannot hold back the others. A plain retry (a 5xx, a lost report)
 *    does not: one passing Amazon error would otherwise split a 30-day report into 30;
 *  - the rest are packed newest first into reports of at most `maxDays` calendar days. Days
 *    between them with no event are inside the range: Amazon sends them too, they are saved
 *    (fresh data, same rows) and no event is touched for them.
 * Reports come back in the order of their first event in `events` (the caller's priority:
 * retention edge, then newest day), at most `limit` of them. Events with unreadable details or no
 * day are returned alone, so the requester handles them exactly as before.
 */
export function planAdvChunks(
  events: EventRow[],
  opts: { today: string; limit: number; maxDays?: number; recentDays?: number; newestDays?: ReadonlyMap<string, string> },
): AdvChunk[] {
  const maxDays = Math.max(1, Math.min(opts.maxDays ?? ADV_MAX_REPORT_DAYS, ADV_MAX_REPORT_DAYS));
  const recentFrom = dayMs(opts.today) - (opts.recentDays ?? 2) * DAY_MS;
  const kinds = new Map<string, Day[]>();
  const loose: AdvChunk[] = [];
  const order = new Map<AdvChunk, number>();

  events.forEach((event, i) => {
    const d = parseDetails(event);
    const day = String(d?.data_start_time ?? '').slice(0, 10);
    if (!d || !/^\d{4}-\d{2}-\d{2}$/.test(day) || d.data_end_time?.slice(0, 10) !== day) {
      const c = { events: [event], start: day, end: day };
      loose.push(c); order.set(c, i);
      return;
    }
    const key = kindKey(event, d);
    const list = kinds.get(key) ?? [];
    list.push({ event, day, order: i, single: d.single_day === true });
    kinds.set(key, list);
  });

  const chunks: AdvChunk[] = [...loose];
  for (const days of kinds.values()) {
    // Newest first; one event per day (a duplicate day goes in its own report, as before).
    days.sort((a, b) => b.day.localeCompare(a.day) || a.order - b.order);
    const seen = new Set<string>();
    let open: { days: Day[] } | null = null;
    const close = () => {
      if (!open) return;
      const c: AdvChunk = { events: open.days.map((x) => x.event), start: open.days[open.days.length - 1]!.day, end: open.days[0]!.day };
      chunks.push(c); order.set(c, Math.min(...open.days.map((x) => x.order)));
      open = null;
    };
    const alone = (x: Day) => { const c: AdvChunk = { events: [x.event], start: x.day, end: x.day }; chunks.push(c); order.set(c, x.order); };

    days.forEach((x, i) => {
      const newestKnown = opts.newestDays?.get(x.event.event_name);
      const newestRecent = i === 0 && dayMs(x.day) >= recentFrom && (!newestKnown || x.day >= newestKnown);
      if (x.single || newestRecent || seen.has(x.day)) { alone(x); seen.add(x.day); return; }
      seen.add(x.day);
      if (open && (dayMs(open.days[0]!.day) - dayMs(x.day)) / DAY_MS > maxDays - 1) close();
      if (!open) open = { days: [] };
      open.days.push(x);
    });
    close();
  }

  return chunks.sort((a, b) => order.get(a)! - order.get(b)!).slice(0, Math.max(0, opts.limit));
}
