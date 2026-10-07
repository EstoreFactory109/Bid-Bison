import { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";

/**
 * The two pickers a stock rule's dialog needs: enabled campaigns, and the ASINs currently
 * advertised.
 *
 * Extracted from the Stock Rules page when the Autopilot page began opening the same dialog
 * in place. Copying the two fetches would have left the dialog's behaviour depending on which
 * page it was opened from — the Autopilot copy would drift, the ASIN failure flag would be
 * forgotten in one of them, and a seller would get a picker on one screen and an empty list
 * on the other for the same account.
 *
 * `failed` is reported rather than raised. The ASIN picker is a convenience and the field
 * also takes typed values, so a failure is not an error the seller has to act on — but the
 * dialog is told, so it can say "we could not load your ASINs, type them instead" rather
 * than showing an empty list that looks like "you have no products".
 */
export function useStockRuleLists(marketplaceId: string | null, enabled = true): {
  campaignList: any[];
  asinList: any[];
  asinListFailed: boolean;
  loading: boolean;
} {
  const [campaignList, setCampaignList] = useState<any[]>([]);
  const [asinList, setAsinList] = useState<any[]>([]);
  const [asinListFailed, setAsinListFailed] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    // `enabled` lets a caller hold the fetch until the dialog is actually wanted. Two lists
    // for an account with thousands of campaigns is not free, and the Autopilot page would
    // otherwise pay for them on every visit to show a button.
    if (!enabled || !marketplaceId) return;
    let cancelled = false;
    setLoading(true);

    const unwrap = (res: any): any[] => {
      const raw = res?.data as any;
      if (!res?.status) return [];
      return Array.isArray(raw) ? raw : raw?.data || raw?.records || [];
    };

    Promise.all([
      MakeApiCall(
        `advertising/get-all-campaigns?campaign_type=SPONSORED_PRODUCTS&marketplace_id=${marketplaceId}&state=ENABLED`,
        "get", null, true,
      ),
      MakeApiCall(`rule-management/get-advertised-asins?marketplace_id=${marketplaceId}`, "get", null, true),
    ]).then(([camps, asins]: any[]) => {
      if (cancelled) return;
      setCampaignList(unwrap(camps));
      setAsinListFailed(!asins?.status);
      setAsinList(unwrap(asins));
      setLoading(false);
    });

    return () => { cancelled = true; };
  }, [marketplaceId, enabled]);

  return { campaignList, asinList, asinListFailed, loading };
}
