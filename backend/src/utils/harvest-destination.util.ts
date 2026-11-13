/**
 * harvest-destination.util.ts — where a winning search term from an AUTOMATIC campaign goes.
 *
 * Amazon takes no keyword and no manual product target in an auto-targeting ad group, so a
 * term that sold in an automatic campaign can only be added somewhere else. Autopilot's
 * harvest rule adds it to an ENABLED MANUAL Sponsored Products campaign that already
 * advertises the same product, in an ad group of the right kind:
 *   - a keyword goes to an ad group that already holds keywords (EXACT / PHRASE / BROAD);
 *   - an ASIN goes to an ad group that already holds product targets.
 * (Amazon refuses keywords and product targets in one SP ad group.) No campaign is ever
 * created. Where several qualify, the pick is deterministic: most 30-day ad sales, then the
 * newest campaign, then the highest id.
 *
 * Pure, for the tests. The data is loaded by autopilotRepository.loadHarvestDestinations.
 */

/** One ad group a harvested term could be added to. Only enabled manual SP campaigns. */
export interface HarvestDestAdGroup {
  campaignId: string;
  campaignName: string;
  adGroupId: string;
  adGroupName: string;
  /** Upper-case ASINs the ad group advertises. */
  asins: Set<string>;
  /** Ad sales of the ad group over the last 30 days. */
  sales30: number;
  /** What the ad group already targets. */
  holdsKeywords: boolean;
  holdsTargets: boolean;
  /** Campaign start date (YYYY-MM-DD or YYYYMMDD), for "newest". */
  campaignStart: string | null;
}

export interface HarvestDestinationIndex {
  /** Upper-case ASINs per source ad group (`${campaignId}|${adGroupId}`) and per source campaign (`${campaignId}|*`). */
  sourceAsins: Map<string, Set<string>>;
  candidates: HarvestDestAdGroup[];
}

export interface HarvestDestination {
  campaignId: string;
  campaignName: string;
  adGroupId: string;
  adGroupName: string;
  /** How many manual campaigns qualified, the chosen one included. */
  qualifying: number;
  /** Every qualifying campaign id, the chosen one first (for the duplicate check). */
  campaignIds: string[];
  /** The log's one-line reason for the choice. */
  why: string;
}

export const emptyHarvestDestinationIndex = (): HarvestDestinationIndex => ({ sourceAsins: new Map(), candidates: [] });

/** ASINs the source ad group advertises, falling back to the whole source campaign. */
export function sourceAsinsOf(index: HarvestDestinationIndex, campaignId: string, adGroupId: string): Set<string> {
  const byGroup = index.sourceAsins.get(`${campaignId}|${adGroupId}`);
  if (byGroup?.size) return byGroup;
  return index.sourceAsins.get(`${campaignId}|*`) ?? new Set();
}

const startKey = (s: string | null): string => String(s ?? '').replace(/-/g, '');

/**
 * The ad group to add one winning term to, or null when the product has no enabled manual
 * campaign with an ad group of the right kind.
 */
export function pickHarvestDestination(
  index: HarvestDestinationIndex,
  source: { campaignId: string; adGroupId: string; kind: 'keyword' | 'asin' },
): HarvestDestination | null {
  const asins = sourceAsinsOf(index, source.campaignId, source.adGroupId);
  if (!asins.size) return null;
  const fits = index.candidates.filter((d) =>
    d.campaignId !== source.campaignId
    && (source.kind === 'keyword' ? d.holdsKeywords && !d.holdsTargets : d.holdsTargets && !d.holdsKeywords)
    && [...d.asins].some((a) => asins.has(a)));
  if (!fits.length) return null;

  const byCampaign = new Map<string, { sales: number; start: string; groups: HarvestDestAdGroup[] }>();
  for (const d of fits) {
    const c = byCampaign.get(d.campaignId) ?? { sales: 0, start: startKey(d.campaignStart), groups: [] };
    c.sales += d.sales30;
    c.groups.push(d);
    byCampaign.set(d.campaignId, c);
  }
  const ranked = [...byCampaign.entries()].sort(([ia, a], [ib, b]) =>
    b.sales - a.sales || b.start.localeCompare(a.start) || ib.localeCompare(ia));
  const [campaignId, best] = ranked[0]!;
  const group = [...best.groups].sort((a, b) => b.sales30 - a.sales30 || a.adGroupId.localeCompare(b.adGroupId))[0]!;
  const why = ranked.length === 1
    ? 'the only enabled manual campaign advertising this product'
    : `highest 30-day ad sales of ${ranked.length} enabled manual campaigns advertising this product`;
  return {
    campaignId,
    campaignName: group.campaignName,
    adGroupId: group.adGroupId,
    adGroupName: group.adGroupName,
    qualifying: ranked.length,
    campaignIds: ranked.map(([id]) => id),
    why,
  };
}
