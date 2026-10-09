import React, { useContext, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import KeywordSearchTerm from "./lib/keyword-searchterm-targeting";
import NegativeKeywordTargeting from "./lib/negative-keyword-targeting";
import ManageNegatives from "./lib/manage-negatives";
import HarvestingAutomation from "./lib/harvesting-automation";
import BetaBadge from "../../../../component/beta-badge";
import { GlobalContext } from "../../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
} from "../../../../config";
import { Select } from "antd";
import { httpClient } from "../../../../core/api/httpClient";
import { canLoadPageData } from "../../../../core/auth/subscriptionAccess";

const ACCENT = "#E5484D";

// The first two tabs ADD negatives (they list search-term candidates from the reports).
// The third lists the negatives that already exist on Amazon — the only place they can be
// removed.
const TABS = [
  { key: "keyword-targeting", label: "Search term as keyword" },
  { key: "negative-keyword-targeting", label: "Negative keyword targeting" },
  { key: "manage-negatives", label: "Manage negatives", beta: true },
  // Last, because the three before it are the manual work and this is the alternative to
  // doing it: a seller who has never heard of Autopilot still reads the page left to right
  // and finds what they came for first.
  { key: "automation", label: "Automation", beta: true },
];

/**
 * Selected vs unselected has to be legible at a glance.
 *
 * The previous styling differed only in the border's alpha (0.76 vs 0.12 of the same red)
 * against an identical background — a difference of a few pixels in a colour the eye reads
 * as the same. With two tabs that was merely weak; with three, users could not tell which
 * one they were on. The selected tab now fills with the accent and inverts its text, which
 * is the one contrast that survives a glance.
 */
const tabStyle = (active: boolean): React.CSSProperties => ({
  background: active ? ACCENT : "rgba(229, 72, 77, 0.06)",
  color: active ? "#FFFFFF" : ACCENT,
  fontWeight: active ? 600 : 400,
  borderRadius: "20px 20px 0px 0px",
  borderColor: active ? ACCENT : "rgba(229, 72, 77, 0.12)",
  borderStyle: "solid",
  borderWidth: "1px 1px 0px 1px",
});

const KeywordTargeting = (props) => {
  // The open tab IS the path -- /keyword-management/keyword-harvesting/<tab> -- rather
  // than component state. All three tabs used to share one address, so a tab could not
  // be linked to, a refresh always dropped back to the first one, and the address bar
  // disagreed with what was on screen.
  //
  // Read from the last path segment, which also makes the legacy
  // /keyword-management/keyword-targeting resolve to the first tab with no redirect.
  const location = useLocation();
  const navigate = useNavigate();
  const segment = location.pathname.split("/").filter(Boolean).pop();
  const mode = TABS.some((t) => t.key === segment) ? segment : "keyword-targeting";
  // replace: true so flicking between tabs does not bury the page the user came from
  // under a stack of history entries.
  const setMode = (key: string) =>
    navigate(`/keyword-management/keyword-harvesting/${key}`, { replace: true });
  const contextValue = useContext(GlobalContext);
  const [loading, setLoading] = useState(true);
  const [selected_marketplace, set_selected_marketplace] = useState(null);
  // What Autopilot is doing on this page's behalf, if anything. Without it a seller who
  // switched automatic harvesting on during setup lands here, sees the same manual tables
  // as before, and has no way to tell whether it is running — or whether it is configured
  // but still waiting for the first weekly plan, which is the normal state for a new
  // account and looks identical.
  const [autoHarvest, setAutoHarvest] = useState<any>(null);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  const [allowApi, setAllowApi] = useState(false);

  useEffect(() => {
    localStorage.setItem("token_type", "");
    const userDataRaw = localStorage.getItem("user_data");
    const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
    const stripeStatus = userData?.stripe_status;
    const isAllowed = canLoadPageData(stripeStatus);

    setAllowApi(isAllowed);
    if (!isAllowed) {
      setLoading(false);
      return; // Do not call any API on this page
    }
    if (isAllowed) {
      if (contextValue?.data?.user_type == 2) {
        if (localStorage.getItem("sub_user_list")) {
          GetMarketplace();
        } else {
          setLoading(false);
          DisplayNotification("error", "Error", "User not found");
        }
      } else {
        GetMarketplace();
      }
    }
  }, [contextValue?.data?.selected_sub_user, (contextValue as any)?.data?.selected_account]);

  const GetMarketplace = async () => {
    const marketplace = await GetMarketplaceDropdown();
    if (marketplace?.marketplace_list?.length > 0) {
      set_marketplace_list(marketplace?.marketplace_list);
      set_selected_marketplace(
        getPreferredMarketplaceId(marketplace?.marketplace_list)
      );
      set_currency_list(marketplace?.currency_list);
      set_selected_currency_sign(
        marketplace?.currency_list[
          getPreferredMarketplaceId(marketplace?.marketplace_list)
        ]
      );
    } else {
      setLoading(false);
    }
  };
  useEffect(() => {
    if (!selected_marketplace) return;
    let cancelled = false;
    httpClient
      .get<any>("autopilot/settings", { marketplace_id: selected_marketplace }, true)
      .then((res) => { if (!cancelled) setAutoHarvest((res?.data as any)?.data ?? null); })
      .catch(() => { /* the page works without it */ });
    return () => { cancelled = true; };
  }, [selected_marketplace]);

  const harvestNotice = (() => {
    if (!autoHarvest || autoHarvest.mode === "off" || !autoHarvest.harvesting_enabled) return null;
    const rule = autoHarvest.harvest_rule;
    const clicks = autoHarvest.harvest_min_clicks ?? 10;
    if (rule?.status === "ACTIVE") {
      return `Autopilot is harvesting automatically — search terms with ${clicks}+ clicks and a sale are promoted, and terms burning clicks without one are negated. The rule is called "Autopilot — keyword harvesting" in your rule list.`;
    }
    // Configured, but nothing has been created yet: harvesting needs campaigns to harvest
    // from, so the rule appears with the first weekly plan.
    return `Automatic harvesting is switched on and starts with your first Autopilot plan — it needs campaign data before it can promote anything. You can still harvest by hand below in the meantime.`;
  })();

  return (
    <div className="container-fluid" id="kt_content_container">
      {harvestNotice && mode !== "automation" && (
        <div className="alert alert-light-primary d-flex align-items-start py-3 px-4 mb-6">
          <i className="ki-outline ki-rocket fs-2 me-3 mt-1" />
          <div className="fs-7">{harvestNotice}</div>
        </div>
      )}
      <div className="row mb-8 px-0 mx-0">
        {/* One row, never wrapped. Four tabs at the old padding did not fit beside the
            marketplace picker, so Automation dropped onto a line of its own and read as
            something separate. Tighter padding fits them; on a narrow screen the row scrolls
            sideways instead of breaking. */}
        <div
          className="col-12 col-md-9 px-0 mx-0 d-flex flex-nowrap align-items-end"
          style={{ borderBottom: "1px solid #E5484D", overflowX: "auto", overflowY: "hidden" }}
        >
          {TABS.map(({ key, label, beta }) => (
            <button
              key={key}
              className="btn btn-sm mx-1 px-5 fs-6 flex-shrink-0"
              style={{ ...tabStyle(mode === key), whiteSpace: "nowrap" }}
              onClick={() => setMode(key)}
            >
              {label}
              {beta && <BetaBadge />}
            </button>
          ))}
        </div>
        <div className="col-12 col-md-3 d-flex justify-content-end">
          <div className="position-relative me-2">
            <Select
              className="w-200px"
              size="large"
              placeholder="Select Marketplace"
              options={GetMarketplaceList(marketplace_list)}
              value={selected_marketplace}
              open={false}
              suffixIcon={null}
              style={{ pointerEvents: 'none' }}
            />
          </div>
        </div>
      </div>
      <div className="row">
        {mode === "keyword-targeting" && (
          <KeywordSearchTerm
            loading={loading}
            setLoading={setLoading}
            selected_marketplace={selected_marketplace}
            marketplace_list={marketplace_list}
            set_selected_marketplace={set_selected_marketplace}
            currency={selected_currency_sign}
            {...props}
          />
        )}
      </div>
      <div className="row">
        {mode === "negative-keyword-targeting" && (
          <NegativeKeywordTargeting
            loading={loading}
            setLoading={setLoading}
            selected_marketplace={selected_marketplace}
            marketplace_list={marketplace_list}
            currency={selected_currency_sign}
            {...props}
          />
        )}
      </div>
      <div className="row">
        {mode === "manage-negatives" && (
          <ManageNegatives
            selected_marketplace={selected_marketplace}
            marketplace_list={marketplace_list}
            {...props}
          />
        )}
      </div>
      <div className="row">
        {mode === "automation" && (
          <HarvestingAutomation marketplaceId={selected_marketplace} />
        )}
      </div>
    </div>
  );
};

export default KeywordTargeting;
