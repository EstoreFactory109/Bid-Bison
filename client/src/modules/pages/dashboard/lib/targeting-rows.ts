/** Rows of the Dashboard targeting cards (Total Ad Spend / Ad Sales / ACoS / RoAS). */

export type TargetingBlock = {
  total_ad_spends?: Record<string, number>;
  total_ad_sales?: Record<string, number>;
  total_acos?: Record<string, number>;
  total_roas?: Record<string, number>;
  all_performance_total?: Record<string, number>;
};

// SP match types first, then the ad types the backend sends as one row each (SB, SD, ST).
export const ROW_ORDER = ["Auto", "PAT", "Phrase", "Exact", "Broad", "SB", "SD", "ST"];
const rowRank = (k: string) => {
  const i = ROW_ORDER.indexOf(k);
  return i === -1 ? ROW_ORDER.length : i;
};

/** Rows to list: every type with spend or sales in the period, so the rows add up to the total. */
export const targetingRowKeys = (block: TargetingBlock | undefined): string[] => {
  const spends = block?.total_ad_spends ?? {};
  const sales = block?.total_ad_sales ?? {};
  return Object.keys({ ...spends, ...sales })
    .filter((k) => Number(spends[k] || 0) !== 0 || Number(sales[k] || 0) !== 0)
    .sort((a, b) => rowRank(a) - rowRank(b));
};
