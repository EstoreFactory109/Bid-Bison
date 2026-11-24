/**
 * harvest-campaign.service.ts — the data side of Autopilot's harvest campaigns (one exact-match
 * Sponsored Products campaign per parent ASIN, utils/harvest-campaign.util.ts). Used only by
 * workers/keyword-harvesting.worker.ts for Autopilot's own rule, and only when
 * AUTOPILOT_HARVEST_CAMPAIGNS=true.
 *
 *   - `prepare` reads, for the winners of one run: the parent of every advertised child ASIN,
 *     which children sold in each source ad group, and the harvest campaigns that exist (the
 *     tenant table, then by name). If the table cannot be read it returns null and the run
 *     behaves as today: a campaign is never created when we cannot tell whether one exists.
 *   - `create` creates one through advertisingService.createCampaign (the app's own SP path),
 *     saves it, writes History and the Autopilot diary line.
 *   - `addProducts` adds product ads for children that started selling after it was created.
 */

import type { Pool } from 'mysql2/promise';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { maxBidRepository } from '../repositories/max-bid.repository.js';
import { loadSkusByAsin } from '../repositories/product-sku.repository.js';
import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { advertisingService } from './advertising.service.js';
import { changeEventService, type ChangeEventInput } from './change-event.service.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { logger } from '../utils/logger.js';
import { sourceAsinsOf, type HarvestDestinationIndex } from '../utils/harvest-destination.util.js';
import {
  HARVEST_CAMPAIGN_CREATED_KIND,
  HARVEST_CAMPAIGN_SUGGESTED_KIND,
  HARVEST_KEYWORD_AD_GROUP,
  HARVEST_TARGET_AD_GROUP,
  harvestCampaignBudget,
  harvestCampaignCreatedMessage,
  harvestCampaignName,
  harvestCampaignSuggestedMessage,
  parentForWinner,
  type HarvestCampaignRef,
} from '../utils/harvest-campaign.util.js';
import type { CreateCampaignRequest } from '../types/advertising.types.js';
import { todayYmd, ymd } from '../utils/time.util.js';

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/** What one run knows about harvest campaigns. */
export interface HarvestCampaignContext {
  /** The parent of a winner's source ad group and the children of it that sold; null = unknown. */
  parentFor(source: { campaignId: string; adGroupId: string }): { parent: string; children: string[] } | null;
  /** Harvest campaigns by parent ASIN (upper case). Mutated as campaigns are created. */
  campaigns: Map<string, HarvestCampaignRef>;
}

export interface HarvestRunScope {
  userId: string;
  dbName: string;
  marketplaceId: string;
  /** The Autopilot harvest master, for History (shown as Autopilot). */
  masterId: number;
}

export const harvestCampaignService = {
  async prepare(
    pool: Pool,
    marketplaceId: string,
    sources: Array<{ campaignId: string; adGroupId: string }>,
    index: HarvestDestinationIndex,
  ): Promise<HarvestCampaignContext | null> {
    let campaigns: Map<string, HarvestCampaignRef>;
    try {
      campaigns = await autopilotRepository.loadHarvestCampaigns(pool, marketplaceId);
    } catch (err) {
      logger.warn(`harvest-campaign: table not readable marketplace=${marketplaceId}, keeping the old routing: ${errText(err)}`);
      return null;
    }
    const sold = await autopilotRepository.soldAsinsByAdGroup(pool, marketplaceId, sources.map((s) => s.adGroupId));
    const soldOf = (s: { campaignId: string; adGroupId: string }): Array<{ asin: string; sales: number }> => {
      const rows = sold.get(s.adGroupId) ?? [];
      // No report rows: every ASIN the ad group (else the campaign) advertises, with no sales.
      return rows.length ? rows : [...sourceAsinsOf(index, s.campaignId, s.adGroupId)].map((asin) => ({ asin, sales: 0 }));
    };
    const allChildren = new Set<string>();
    for (const s of sources) for (const r of soldOf(s)) allChildren.add(r.asin.toUpperCase());
    const parents = await autopilotRepository.loadParentAsins(pool, marketplaceId, [...allChildren]);

    const parentFor = (s: { campaignId: string; adGroupId: string }) => parentForWinner(soldOf(s), parents);
    // Parents with no saved row: look for a campaign of that name (created, but never saved).
    const unsaved = [...new Set(sources.map((s) => parentFor(s)?.parent).filter((p): p is string => !!p))]
      .filter((p) => !campaigns.has(p));
    if (unsaved.length) {
      const byName = await autopilotRepository.findHarvestCampaignsByName(pool, marketplaceId, unsaved);
      for (const [p, ref] of byName) campaigns.set(p, ref);
    }
    return { parentFor, campaigns };
  },

  /**
   * Creates the harvest campaign of one parent: "Exact keywords" and "Product targets" ad groups,
   * each advertising the children that sold (by SKU, which sellers need). Budget per
   * harvestCampaignBudget, held at the account's SP max daily budget. Returns the campaign, or
   * the reason it was not created (nothing is retried in the same run).
   */
  async create(
    pool: Pool,
    scope: HarvestRunScope,
    i: { parent: string; children: string[]; spend30: number; defaultBid: number; keywords: number },
  ): Promise<{ ok: true; ref: HarvestCampaignRef; budget: number } | { ok: false; reason: string }> {
    const { dbName, marketplaceId } = scope;
    const skus = await loadSkusByAsin(pool, marketplaceId, i.children).catch((err: unknown) => {
      logger.warn(`harvest-campaign: SKU lookup failed parent=${i.parent}: ${errText(err)}`);
      return new Map<string, string>();
    });
    const products = i.children.filter((a) => skus.has(a)).map((a) => ({ asin: a, sku: skus.get(a)! }));
    if (!products.length) return { ok: false, reason: `no SKU known for ${i.children.join(', ')}` };

    const limits = await maxBidRepository.getLimits(dbName, marketplaceId).catch(() => null);
    const budget = harvestCampaignBudget(i.spend30, {
      maxDailyBudget: limits?.max_daily_budget.SP ?? null,
      decimals: getBidLimits(marketplaceId).decimals,
    });
    const name = harvestCampaignName(i.parent);
    const adGroup = (n: string) => ({ name: n, state: 'ENABLED', default_bid: i.defaultBid, product_ads: products });
    const body = {
      marketplace_id: marketplaceId,
      campaign_data: {
        name, campaign_ad_type: 'SP', targeting_type: 'MANUAL', daily_budget: budget, state: 'ENABLED',
      },
      ad_groups_data: [adGroup(HARVEST_KEYWORD_AD_GROUP), adGroup(HARVEST_TARGET_AD_GROUP)],
    } as unknown as CreateCampaignRequest;

    let campaignId: string | null = null;
    let adGroupIds: Array<string | null> = [];
    try {
      const res = await advertisingService.createCampaign(scope.userId, body) as unknown as {
        campaign_id?: string | null; ad_group_ids?: Array<string | null>;
      };
      campaignId = res.campaign_id ? String(res.campaign_id) : null;
      adGroupIds = res.ad_group_ids ?? [];
    } catch (err) {
      return { ok: false, reason: errText(err) };
    }
    if (!campaignId) return { ok: false, reason: 'Amazon returned no campaign id' };

    const ref: HarvestCampaignRef = {
      parentAsin: i.parent, campaignId, campaignName: name,
      keywordAdGroupId: adGroupIds[0] ?? null, targetAdGroupId: adGroupIds[1] ?? null,
      asins: products.map((p) => p.asin), state: 'ENABLED',
    };
    // The campaign exists on Amazon now: a failed save is logged, never a failed run (a later
    // run finds it by name).
    await autopilotRepository.saveHarvestCampaign(pool, marketplaceId, { ...ref, dailyBudget: budget })
      .catch((err: unknown) => logger.error(`harvest-campaign: created campaign=${campaignId} but could not save it: ${errText(err)}`));

    const base = { marketplace_id: marketplaceId, ad_type: 'SP' as const, source: 'harvest' as const, source_id: scope.masterId };
    const rows: ChangeEventInput[] = [{
      ...base, entity_type: 'campaign', entity_id: campaignId, entity_label: name,
      campaign_id: campaignId, campaign_name: name, field: 'created', new_value: budget,
    }];
    [[ref.keywordAdGroupId, HARVEST_KEYWORD_AD_GROUP], [ref.targetAdGroupId, HARVEST_TARGET_AD_GROUP]].forEach(([id, n]) => {
      if (id) rows.push({ ...base, entity_type: 'ad_group', entity_id: id, entity_label: n, campaign_id: campaignId, campaign_name: name, ad_group_id: id, ad_group_name: n, field: 'created' });
    });
    await changeEventService.record(pool, rows);

    await autopilotRepository.addEvent(dbName, {
      marketplace_id: marketplaceId,
      kind: HARVEST_CAMPAIGN_CREATED_KIND,
      message: harvestCampaignCreatedMessage({
        campaignName: name, parentAsin: i.parent, keywords: i.keywords, budget, currency: currencySymbolFor(marketplaceId),
      }),
      detail: { campaign_id: campaignId, campaign_name: name, parent_asin: i.parent, children: ref.asins, keywords: i.keywords, budget },
    });
    logger.info(
      `harvest-campaign: created campaign=${campaignId} "${name}" parent=${i.parent} children=${ref.asins.join(',')} ` +
      `budget=${budget} adGroups=${adGroupIds.join(',')} userId=${scope.userId}`,
    );
    return { ok: true, ref, budget };
  },

  /**
   * Adds product ads for children that sold but the campaign does not advertise yet, in both of
   * its ad groups, and saves the new list. Best-effort: a refusal is logged, the run goes on.
   */
  async addProducts(pool: Pool, scope: HarvestRunScope, ref: HarvestCampaignRef, children: string[]): Promise<void> {
    const missing = [...new Set(children.map((c) => c.toUpperCase()))].filter((c) => !ref.asins.includes(c));
    if (!missing.length) return;
    try {
      const skus = await loadSkusByAsin(pool, scope.marketplaceId, missing);
      const groups = [ref.keywordAdGroupId, ref.targetAdGroupId].filter((g): g is string => !!g);
      const items = missing.filter((a) => skus.has(a)).flatMap((asin) =>
        groups.map((g) => ({ campaign_id: ref.campaignId, ad_group_id: g, asin, sku: skus.get(asin)!, state: 'ENABLED' })));
      if (!items.length) return;
      const res = await new AmazonAdvertisingClient(scope.dbName, scope.marketplaceId).createProductAds(items);
      const accepted = items
        .map((x, k) => ({ x, r: res[k] as ({ code?: string; adId?: string } | undefined) }))
        .filter(({ r }) => String(r?.code ?? '').toUpperCase() === 'SUCCESS');
      if (!accepted.length) {
        logger.warn(`harvest-campaign: product ads refused campaign=${ref.campaignId}: ${res[0]?.details ?? res[0]?.code ?? 'no answer'}`);
        return;
      }
      ref.asins = [...new Set([...ref.asins, ...accepted.map(({ x }) => x.asin)])];
      await changeEventService.record(pool, accepted.map(({ x, r }) => ({
        marketplace_id: scope.marketplaceId, ad_type: 'SP' as const, source: 'harvest' as const, source_id: scope.masterId,
        entity_type: 'product_ad' as const, entity_id: r?.adId ? String(r.adId) : null,
        entity_label: x.asin, campaign_id: ref.campaignId, campaign_name: ref.campaignName, ad_group_id: x.ad_group_id, field: 'created' as const,
      })));
      await autopilotRepository.saveHarvestCampaign(pool, scope.marketplaceId, { ...ref, dailyBudget: null });
    } catch (err) {
      logger.warn(`harvest-campaign: adding products failed campaign=${ref.campaignId}: ${errText(err)}`);
    }
  },

  /** "Ask me first": one diary line a day naming the parents a harvest campaign would be made for. Best-effort. */
  async noteSuggested(dbName: string, marketplaceId: string, parents: string[], terms: number): Promise<void> {
    if (!parents.length || terms <= 0) return;
    try {
      const last = await autopilotRepository.lastEventOfKind(dbName, marketplaceId, [HARVEST_CAMPAIGN_SUGGESTED_KIND]);
      if (last && ymd(new Date(last.created_at * 1000)) === todayYmd()) return;
      await autopilotRepository.addEvent(dbName, {
        marketplace_id: marketplaceId,
        kind: HARVEST_CAMPAIGN_SUGGESTED_KIND,
        message: harvestCampaignSuggestedMessage({ parents, terms }),
        detail: { parents, terms },
      });
    } catch (err) {
      logger.warn(`harvest-campaign: suggestion diary note failed marketplace=${marketplaceId}: ${errText(err)}`);
    }
  },
};
