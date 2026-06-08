export function makeJobId(queue: string, userId: string, type: string, suffix?: string): string {
  const parts = [queue, userId, type];
  if (suffix) parts.push(suffix);
  return parts.join('_');
}

export function makeDailyJobId(queue: string, userId: string, type: string, date?: string): string {
  const d = date ?? new Date().toISOString().slice(0, 10);
  return makeJobId(queue, userId, type, d);
}

export function makeHourlyJobId(queue: string, userId: string, type: string): string {
  const h = new Date().toISOString().slice(0, 13);
  return makeJobId(queue, userId, type, h);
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
