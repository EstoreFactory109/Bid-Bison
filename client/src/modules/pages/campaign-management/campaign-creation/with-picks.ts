/**
 * The Sponsored Display / Sponsored TV wizards keep the chosen products and targets in their
 * own state; the backend reads them from each ad group. This puts them there, and makes an
 * ad group named after the campaign when the seller added none (otherwise nothing is created
 * below the campaign).
 */
export function withPicks(
  adGroups: Array<Record<string, any>> | undefined,
  campaignName: string | undefined,
  products: Array<Record<string, any>> | undefined,
  targets: Array<Record<string, any>> | undefined,
): Array<Record<string, any>> {
  const groups = adGroups?.length ? adGroups : [{ name: `${campaignName || "Campaign"} - Ad Group`, state: "ENABLED", default_bid: 0.02 }];
  const product_ads = (products ?? [])
    .map((p) => ({ asin: p?.asin1 ?? p?.asin ?? "", sku: p?.seller_sku ?? p?.sku ?? "" }))
    .filter((p) => p.asin || p.sku);
  const product_targeting = (targets ?? [])
    .map((t) => ({
      expression_type: t?.expression_type ?? t?.type ?? "",
      expression_value: t?.expression_value ?? t?.value ?? t?.category_id ?? "",
      ...(Array.isArray(t?.expression) ? { expression: t.expression } : {}),
      ...(t?.bid != null ? { bid: Number(t.bid) } : {}),
    }))
    .filter((t) => t.expression_type && t.expression_value);
  return groups.map((g) => ({ ...g, product_ads, product_targeting }));
}
