function r2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function calcAcos(spend: number, sales: number): number {
  return sales > 0 ? r2((spend / sales) * 100) : 0;
}

export function calcRoas(sales: number, spend: number): number {
  return spend > 0 ? r2(sales / spend) : 0;
}

export function calcRoasPer(sales: number, spend: number): number {
  return spend > 0 ? r2((sales / spend) * 100) : 0;
}

export function calcCpc(spend: number, clicks: number): number {
  return clicks > 0 ? r2(spend / clicks) : 0;
}

export function calcCtr(clicks: number, impressions: number): number {
  return impressions > 0 ? r2((clicks / impressions) * 100) : 0;
}

export function calcCpm(spend: number, impressions: number): number {
  return impressions > 0 ? r2((spend / impressions) * 1000) : 0;
}

export function calcSpm(sales: number, impressions: number): number {
  return impressions > 0 ? r2((sales / impressions) * 1000) : 0;
}

export function calcSpc(sales: number, clicks: number): number {
  return clicks > 0 ? r2(sales / clicks) : 0;
}

export function calcCvr(purchases: number, clicks: number): number {
  return clicks > 0 ? r2(purchases / clicks) : 0;
}

export function sumColumn(rows: Record<string, unknown>[], key: string): number {
  return r2(rows.reduce((s, r) => s + (Number(r[key]) || 0), 0));
}
