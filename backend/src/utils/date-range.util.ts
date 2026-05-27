function formatDate(d: Date): string {
  return d.toISOString().slice(0, 10);
}

export function getDefaultDateRange(): { start_date: string; end_date: string } {
  const end = new Date();
  const start = new Date();
  start.setDate(start.getDate() - 30);
  return { start_date: formatDate(start), end_date: formatDate(end) };
}

export function normalizeDateRange(
  start?: string,
  end?: string,
): { start_date: string; end_date: string } {
  const defaults = getDefaultDateRange();
  return {
    start_date: start || defaults.start_date,
    end_date: end || defaults.end_date,
  };
}
