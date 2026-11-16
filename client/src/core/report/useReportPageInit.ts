import { useContext, useEffect, useState } from "react";
import { GlobalContext } from "../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  safeJsonParse,
} from "../../config";
import { canLoadPageData } from "../auth/subscriptionAccess";

/** GetMarketplaceDropdown's answer. */
export type MarketplaceAnswer = { marketplace_list: any[]; currency_list: Record<string, string> };

export interface ReportPageInitOptions {
  /**
   * The page's first load, with the marketplace picked for it (the header account's, else
   * the first). Called once per mount and again when the agency client or account changes.
   * `marketplace` is the whole lookup answer, for a page whose marketplace state is held by
   * its parent page.
   */
  onReady: (marketplaceId: string, marketplace: MarketplaceAnswer) => void;
  /** Nothing will be loaded (no subscription, no client picked, no marketplace). */
  onIdle: () => void;
  /** false skips the subscription check (pages that never had one). Default true. */
  checkSubscription?: boolean;
}

/**
 * The start-up every report page shared: skip the API when the subscription does not allow
 * it, make an agency pick a client first, load the Advertising marketplaces and pick one.
 * Holds the marketplace and currency state the page's filters and columns read.
 */
export function useReportPageInit({ onReady, onIdle, checkSubscription = true }: ReportPageInitOptions) {
  const contextValue = useContext(GlobalContext);
  const [allowApi, setAllowApi] = useState(false);
  const [marketplaceList, setMarketplaceList] = useState<any[]>([]);
  const [selectedMarketplace, setSelectedMarketplace] = useState<any>(null);
  const [currencyList, setCurrencyList] = useState<Record<string, string>>({});
  const [currencySign, setCurrencySign] = useState<string>("");

  const loadMarketplaces = async () => {
    const marketplace = await GetMarketplaceDropdown();
    if (marketplace?.marketplace_list?.length > 0) {
      const preferredId = getPreferredMarketplaceId(marketplace.marketplace_list);
      setMarketplaceList(marketplace.marketplace_list);
      setSelectedMarketplace(preferredId);
      setCurrencyList(marketplace.currency_list);
      setCurrencySign(marketplace.currency_list?.[preferredId]);
      onReady(preferredId, marketplace);
    } else {
      onIdle();
    }
  };

  useEffect(() => {
    localStorage.setItem("token_type", "");
    const isAllowed =
      !checkSubscription || canLoadPageData(safeJsonParse(localStorage.getItem("user_data"))?.stripe_status);
    setAllowApi(isAllowed);
    if (!isAllowed) {
      onIdle();
      return; // Do not call any API on this page
    }
    if (contextValue?.data?.user_type == 2 && !localStorage.getItem("sub_user_list")) {
      onIdle();
      DisplayNotification("error", "Error", "User not found");
      return;
    }
    loadMarketplaces().catch((error) => {
      onIdle();
      DisplayNotification("error", "Error", error instanceof Error ? error.message : "Could not load marketplaces");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextValue?.data?.selected_sub_user, contextValue?.data?.selected_account]);

  /** The marketplace dropdown changed: the currency sign follows it. */
  const selectMarketplace = (id: string) => {
    setSelectedMarketplace(id);
    setCurrencySign(currencyList?.[id]);
  };

  return {
    allowApi,
    marketplaceList,
    selectedMarketplace,
    setSelectedMarketplace,
    currencyList,
    currencySign,
    setCurrencySign,
    selectMarketplace,
  };
}
