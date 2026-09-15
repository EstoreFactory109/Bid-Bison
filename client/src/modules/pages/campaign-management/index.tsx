import React, { useMemo, useRef } from "react";
import { useSearchParams } from "react-router-dom";
import Campaign from "./campaign";
import CampaignDetails from "./campaign-details";

/** Tabs CampaignDetails knows how to render. Anything else falls back to the list. */
const DETAIL_TABS = new Set(["ad_group", "keywords", "product_ads", "sb_creative"]);

/**
 * Which campaign is open, and on which tab, lives in the URL rather than in component
 * state.
 *
 * It used to be local state, so drilling into a campaign and switching tabs left the
 * address bar on /campaign the whole time: the view could not be linked to, a refresh
 * threw you back to the list, and the browser's Back button left the page entirely
 * instead of returning to it.
 *
 * Only the four fields the detail tabs actually read are carried in the URL
 * (campaign_id, campaign_name, ad_type, marketplace_id), which is enough to rebuild
 * the view on a cold load without re-fetching the campaign row.
 */
export default function (props) {
  const [searchParams, setSearchParams] = useSearchParams();

  const campaignId = searchParams.get("campaign_id") ?? "";
  const tabParam = searchParams.get("tab") ?? "";
  // A campaign id with no usable tab still opens the campaign, on its first tab —
  // that makes /campaign?campaign_id=... a valid link to paste.
  const isVisible = !campaignId
    ? "campaign"
    : DETAIL_TABS.has(tabParam)
    ? tabParam
    : "ad_group";

  const selctedCampaignData = useMemo(
    () => ({
      campaign_id: campaignId,
      campaign_name: searchParams.get("campaign_name") ?? "",
      ad_type: searchParams.get("ad_type") ?? "",
      marketplace_id: searchParams.get("marketplace_id") ?? "",
    }),
    [searchParams, campaignId]
  );

  // The list calls setSelctedCampaignData(record) and setIsVisible(tab) back to back.
  // Writing the URL from both would push two history entries for one click, so the
  // record is parked here and written once, when the tab is set.
  const pendingCampaign = useRef(null);
  const setSelctedCampaignData = (record) => {
    pendingCampaign.current = record ?? null;
  };

  const setIsVisible = (next) => {
    if (!next || next === "campaign") {
      pendingCampaign.current = null;
      setSearchParams({});
      return;
    }
    const rec = pendingCampaign.current ?? selctedCampaignData;
    const params = { tab: next };
    for (const key of ["campaign_id", "campaign_name", "ad_type", "marketplace_id"]) {
      if (rec?.[key]) params[key] = String(rec[key]);
    }
    setSearchParams(params);
  };

  return isVisible === "campaign" ? (
    <Campaign
      {...props}
      isVisible={isVisible}
      setIsVisible={setIsVisible}
      setSelctedCampaignData={setSelctedCampaignData}
    />
  ) : (
    <CampaignDetails
      {...props}
      isVisible={isVisible}
      setIsVisible={setIsVisible}
      selctedCampaignData={selctedCampaignData}
    />
  );
}
