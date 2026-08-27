// Deterministic BullMQ job ids.
//
// IMPORTANT: never build the jobId of a *repeatable* job (`.add(..., { repeat })`) from a
// timestamp. BullMQ derives a scheduler's key from md5(`${name}:${jobId}:${endDate}:${tz}:${pattern}`),
// so a jobId that changes over time does not update the existing schedule — it registers an
// additional, independent one, and the previous schedule keeps firing forever. The removed
// `makeDailyJobId`/`makeHourlyJobId` helpers did exactly that and silently accumulated one extra
// scheduler per queue per user+marketplace every calendar day (~15.6k live schedulers, up to 40
// duplicates of a single daily job) until they were replaced by the stable builders below.
//
// One-shot jobs are the opposite case: there, embedding a date in the jobId is the intended way to
// allow exactly one run per period. Those ids are written inline at their call sites.

export function makeJobId(queue: string, userId: string, type: string, suffix?: string): string {
  const parts = [queue, userId, type];
  if (suffix) parts.push(suffix);
  return parts.join('_');
}

export function makeMarketplaceJobId(
  queue: string,
  userId: string,
  marketplaceId: string,
  type: string,
  suffix?: string,
): string {
  const parts = [queue, userId, marketplaceId, type];
  if (suffix) parts.push(suffix);
  return parts.join('_');
}
