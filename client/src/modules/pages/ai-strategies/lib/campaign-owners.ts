/**
 * Who sets the bids of each campaign now (GET rule-presets/campaign-owners): switched-on AI
 * strategies (Autopilot's marked) and Rule Book bid rules. Campaign pickers use it to show
 * "in X" next to a campaign and to leave such campaigns out of "Select all" / the pre-filled
 * list, so a new strategy or bid rule never quietly takes over campaigns something else runs.
 * Ticking one by hand is still allowed: the save asks which should control its bids (409).
 * A failed read means "nothing known" (the save check still runs on the server).
 */
import { useEffect, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";

export type CampaignOwner = { id: number; name: string; autopilot: boolean; kind: "strategy" | "rule" };
export type CampaignOwners = Record<string, CampaignOwner[]>;

// Kept a minute per marketplace: reopening a picker shows the tags at once instead of reading
// again (1 to 2 s on a large account) and redrawing every row when they arrive. A save that
// changes owners clears it (forgetCampaignOwners), and the server checks every save anyway.
const CACHE_MS = 60_000;
const cache = new Map<string, { at: number; owners: CampaignOwners }>();
const EMPTY: CampaignOwners = {};

/** Drops the cached owners (after a strategy or rule was saved, switched or moved). */
export function forgetCampaignOwners(): void { cache.clear(); }

export function useCampaignOwners(marketplaceId: string | undefined, enabled = true): CampaignOwners {
  const usable = enabled && !!marketplaceId && marketplaceId !== "ALL";
  const hit = usable ? cache.get(marketplaceId!) : undefined;
  const fresh = hit && Date.now() - hit.at < CACHE_MS ? hit.owners : null;
  const [owners, setOwners] = useState<CampaignOwners>(fresh ?? EMPTY);
  useEffect(() => {
    if (!usable) { setOwners(EMPTY); return; }
    const cached = cache.get(marketplaceId!);
    if (cached && Date.now() - cached.at < CACHE_MS) { setOwners(cached.owners); return; }
    setOwners(EMPTY);
    let live = true;
    void httpClient.get<any>("rule-presets/campaign-owners", { marketplace_id: marketplaceId }, true).then((res) => {
      if (!res.status) return;
      const records: CampaignOwners = res.data?.data?.records ?? {};
      cache.set(marketplaceId!, { at: Date.now(), owners: records });
      if (live) setOwners(records);
    });
    return () => { live = false; };
  }, [marketplaceId, usable]);
  return owners;
}

/** The owners that would clash with a new owner of this kind (a rule only clashes with AI strategies). */
export function clashingOwners(owners: CampaignOwners, campaignId: string, newKind: "strategy" | "rule"): CampaignOwner[] {
  const list = owners[String(campaignId)] ?? [];
  return newKind === "rule" ? list.filter((o) => o.kind === "strategy") : list;
}

/** "AI strategy "X"" / "Autopilot" / "Rule Book rule "Y"", for a tag next to a campaign. */
export function ownerTag(o: CampaignOwner): string {
  if (o.autopilot) return "Autopilot";
  return o.kind === "rule" ? `Rule Book: ${o.name}` : `In ${o.name}`;
}
