import { Input, Modal as AntModal, Popconfirm, Select, Switch, message } from "antd";
import dayjs from "dayjs";
import React, { useContext, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";
import { GlobalContext } from "../../../commonContext";
import EsfTable from "../../../component/esf-table";
import Pagination from "../../../component/esf-table/lib/pagination";
import NoDataTable from "../../../component/no-data-table";
import {
  ConvertParams,
  DefaultPerPage,
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
  safeJsonParse,
} from "../../../config";
import AddRuleBookModal from "./lib/add-rule";
import StrategyOverlaps from "../ai-strategies/lib/strategy-overlaps";
import { useStrategyOwner } from "../ai-strategies/lib/strategy-conflict-modal";
import { conflictOf } from "../ai-strategies/lib/strategy-conflict";
import RuleClientsModal from "./lib/rule-clients-modal";
import CampaignModal from "./lib/campaign-modal";
import DateWiseActionlogModal from "./lib/date-wise-actionlog-modal";
import ActionLogModal from "./lib/action-log-modal";
import ViewRule from "./lib/view-rule";
import AiStrategies from "../ai-strategies/ai-strategies";
import InventoryGuard from "../inventory-guard/inventory-guard";
import BetaBadge from "../../../component/beta-badge";
import { canLoadPageData } from "../../../core/auth/subscriptionAccess";
import { forgetCampaignOwners } from "../ai-strategies/lib/campaign-owners";
import { lastRunText, nextRunText } from "./lib/run-info";

const TABS = [
  { key: "ai-strategies", label: "AI Strategies" },
  { key: "rule-book", label: "Rule Book" },
  // Stock rules get their own tab rather than a scope inside Rule Book: that form
  // asks for an ad type, a rule type, a schedule and a time period, and a stock
  // rule has exactly one valid answer for each, so it had to grey out a third of
  // itself to show this one thing.
  // Flagged beta — the SD half of the pause path has not been exercised against a live
  // account yet. The badge replaces a "(Beta)" suffix in the label: a parenthetical reads
  // as part of the feature's name and stops registering, which is the opposite of what a
  // caution marker is for.
  { key: "stock-rules", label: "Stock Rules", beta: true },
] as const;
type TabKey = (typeof TABS)[number]["key"];

// A rule broadcast with multiple ad types creates one master_rule_data row per ad type,
// all sharing the same name — a client's own Rule Book lists every row, so without this
// the same rule name appears to repeat with no way to tell the rows apart.
const getAdTypeLabel = (description?: string | null): string => {
  try {
    const adType = JSON.parse(description || "{}")?.ad_type;
    if (adType === "SPONSORED_BRANDS") return "Sponsored Brands";
    if (adType === "SPONSORED_DISPLAY") return "Sponsored Display";
  } catch {
    // not JSON / no ad_type → Sponsored Products (the default for custom rules)
  }
  return "Sponsored Products";
};

const RuleBook = () => {
  // The open tab IS the path -- /automation/ai-strategies, /automation/rule-book,
  // /automation/stock-rules -- rather than component state. Every tab used to share the
  // single address /automation/rule-book, so a tab could not be linked to, a refresh
  // always landed back on AI Strategies, and the address bar disagreed with the screen.
  //
  // The three paths are registered as separate routes onto this same component, so the
  // last segment is the tab name and needs no parsing beyond a whitelist check.
  const location = useLocation();
  const navigate = useNavigate();
  const segment = location.pathname.split("/").filter(Boolean).pop() as TabKey | undefined;
  const activeTab: TabKey =
    segment && TABS.some((t) => t.key === segment) ? segment : "ai-strategies";
  // replace: true so flicking between tabs does not bury the page the user arrived from
  // under a stack of history entries -- Back should leave Automation, not walk the tabs.
  const setActiveTab = (key: TabKey) => navigate(`/automation/${key}`, { replace: true });
  const contextValue = useContext(GlobalContext);
  const isAgency = contextValue?.data?.user_type == 2;

  const [dropdownList, setDropdownList] = useState({});
  const [dropdownLoading, setDropdownLoading] = useState(true);
  const [selectedCamp, setSelectedCamp] = useState([]);
  const [campaignView, setCampaignView] = useState(false);
  const [selectedActionLog, setSelectedActionLog] = useState({});
  const [actionLogView, setActionLogView] = useState(false);
  const [loading, setLoading] = useState(true);
  const [totalPage, setTotalPage] = useState(1);
  const [ruleList, setRuleList] = useState([]);
  const [updatingRuleStatus, setUpdatingRuleStatus] = useState(false);
  const [isOpenRuleBookModal, setIsOpenRuleBookModal] = useState(false);
  const [isOpenViewRuleModal, setIsOpenViewRuleModal] = useState(false);
  const [rule_details, set_rule_details] = useState({});
  const [selected_marketplace, set_selected_marketplace] = useState(null);
  const [marketplace_list, set_marketplace_list] = useState([]);
  const [currency_list, set_currency_list] = useState({});
  const [selected_currency_sign, set_selected_currency_sign] = useState("");
  const [portfolioList, setPortfolioList] = useState([]);
  const [all_filters, set_all_filters] = useState({
    page: 1,
    "per-page": DefaultPerPage,
    name: "",
    marketplace_id: null,
  });
  const [allCampaignList, setAllCampaignList] = useState([]);
  const [allCampaignListLoading, setAllCampaignListLoading] = useState(true);
  const [adGroupList, setAdGroupList] = useState([]);
  const [keywordList, setKeywordList] = useState([]);
  const [allowApi, setAllowApi] = useState(false);
  const [runningRuleId, setRunningRuleId] = useState(null);
  const [selectedRuleForClients, setSelectedRuleForClients] = useState<string | null>(null);
  const [showRuleClientsModal, setShowRuleClientsModal] = useState(false);

  useEffect(() => {
    if (!isAgency) {
      localStorage.setItem("token_type", "");
    }
    const userDataRaw = localStorage.getItem("user_data");
    const userData = safeJsonParse(userDataRaw);
    const stripeStatus = userData?.stripe_status;
    const isAllowed = canLoadPageData(stripeStatus);

    setAllowApi(isAllowed);
    if (!isAllowed) {
      setLoading(false);
      return;
    }
    if (isAllowed) {
      GetAllDropdownValue();
      if (isAgency) {
        GetAgencyBroadcastRules();
      } else {
        GetMarketplace();
      }
    }
  }, [contextValue?.data?.selected_sub_user]);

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
      set_all_filters({
        ...all_filters,
        marketplace_id: getPreferredMarketplaceId(marketplace?.marketplace_list),
      });
      GetCampaignList(getPreferredMarketplaceId(marketplace?.marketplace_list));
      GetRuleManagementList({
        ...all_filters,
        marketplace_id: getPreferredMarketplaceId(marketplace?.marketplace_list),
      });
      GetPortfolioList(getPreferredMarketplaceId(marketplace?.marketplace_list));
    } else {
      setLoading(false);
    }
  };

  const GetPortfolioList = async (marketplace_id) => {
    const response = await MakeApiCall(
      `advertising/all-portfolios?marketplace_id=${marketplace_id}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      // all-portfolios returns { success, message, data: [...] }; older builds returned a
      // bare array. Normalize to an array so the modal's portfolioList?.map never receives
      // an object (which would throw "map is not a function" — ?. does not guard wrong types).
      const raw = response?.data as any;
      const list = Array.isArray(raw) ? raw : raw?.data || [];
      setPortfolioList(list);
    } else {
      setPortfolioList([]);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetRuleManagementList = async (filters) => {
    // The list is re-read after every change: owners may have moved, so pickers read them again.
    forgetCampaignOwners();
    const response = await MakeApiCall(
      // rule_type_not=inventory keeps the stock rules in their own tab. Without it
      // they would appear here too, as rules whose ad type, schedule and action the
      // Rule Book form cannot edit.
      `rule-management/get-rules${ConvertParams(filters)}&rule_mode_not=AI_STRATEGY&rule_type_not=inventory`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      const d = response?.data as any;
      setLoading(false);
      setRuleList(Array.isArray(d?.records) ? d.records : []);
      setTotalPage(d?.pagination?.totalCount);
    } else {
      setLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetAgencyBroadcastRules = async () => {
    setLoading(true);
    const prevTokenType = localStorage.getItem("token_type");
    localStorage.setItem("token_type", "main_token");
    try {
      const response: any = await MakeApiCall("agency/broadcast/applied-rules", "get", null, true);
      if (response?.status) {
        const d = response?.data as any;
        const list = Array.isArray(d?.data) ? d.data : Array.isArray(d) ? d : [];
        setRuleList(list);
        setTotalPage(list.length);
      } else {
        DisplayNotification("error", "Error", response?.message);
      }
    } finally {
      localStorage.setItem("token_type", prevTokenType ?? "");
      setLoading(false);
    }
  };

  const GetAllDropdownValue = async () => {
    setLoading(true);
    const response = await MakeApiCall(
      `rule-management/get-create-rule-dd-values`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      // API returns { success, message, data: { attributes, operators, ... } };
      // MakeApiCall already unwraps one level into response.data, so the actual
      // dropdown payload is response.data.data. Fall back to response.data for
      // older/unwrapped responses.
      setDropdownList((response?.data as any)?.data ?? response?.data ?? {});
      setDropdownLoading(false);
    } else {
      // setDropdownList({});
      setDropdownList({});
      setDropdownLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetCampaignList = async (marketplace_id, adType = "SPONSORED_PRODUCTS") => {
    setLoading(true);
    const response = await MakeApiCall(
      `advertising/get-all-campaigns?campaign_type=${adType}&marketplace_id=${marketplace_id}&state=ENABLED`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      const raw = response?.data as any;
      const campaignData: any[] = Array.isArray(raw) ? raw : (raw?.data || raw?.records || []);
      setAllCampaignList(campaignData);
      setAllCampaignListLoading(false);

      const newArray = campaignData.map((d) => ({
        campaign_type: d?.campaign_type,
        campaign_id: d?.campaign_id,
      }));
      GetAdGroupList(newArray, marketplace_id);
      GetAllKeywordList(newArray);
    } else {
      setAllCampaignList([]);
      setAllCampaignListLoading(false);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const DeleteRuleAction = async (ruleId) => {
    const response = await MakeApiCall(
      `rule-management/master-rule/${ruleId}`,
      `DELETE`,
      null,
      true
    );
    if (response?.status) {
      setLoading(true);
      message.destroy();
      GetRuleManagementList(all_filters);
      DisplayNotification("success", "Success", response?.message);
    } else {
      setLoading(true);
      message.destroy();
      GetRuleManagementList(all_filters);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const owner = useStrategyOwner();
  const UpdateRuleStatusAction = async (ruleId, data, take_over_campaign_ids?: string[]) => {
    const response = await MakeApiCall(
      `rule-management/update-status-rule/${ruleId}`,
      `put`,
      { ...data, ...(take_over_campaign_ids ? { take_over_campaign_ids } : {}) },
      true
    );
    const conflict = conflictOf(response);
    if (conflict && !take_over_campaign_ids) {
      // One strategy per lever: an AI strategy sets the bids of some of this rule's campaigns.
      const name = (ruleList as any[]).find((r) => r?.id === ruleId)?.name ?? "this rule";
      const choice = await owner.ask(conflict, `"${name}"`, { allowKeep: false, newKind: "rule" });
      if (choice) return UpdateRuleStatusAction(ruleId, data, choice.takeOver);
      // Cancelled: the switch goes back to how it was.
      setLoading(true);
      setUpdatingRuleStatus(false);
      GetRuleManagementList(all_filters);
      return;
    }
    if (response?.status) {
      setLoading(true);
      setUpdatingRuleStatus(false);
      message.destroy();
      GetRuleManagementList(all_filters);
      DisplayNotification("success", "Success", response?.message);
    } else {
      setLoading(true);
      setUpdatingRuleStatus(false);
      message.destroy();
      GetRuleManagementList(all_filters);
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const RunRuleNowAction = async (ruleId, mode = "dry_run") => {
    setRunningRuleId(ruleId);
    message.destroy();
    message.loading(
      mode === "live" ? "Applying rule (live)..." : "Starting test run...",
      0
    );
    const response = await MakeApiCall(
      `rule-management/run-rule/${ruleId}`,
      `post`,
      { mode },
      true
    );
    setRunningRuleId(null);
    message.destroy();
    if (response?.status) {
      DisplayNotification("success", "Success", response?.message);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const confirmRunLive = (ruleId) => {
    AntModal.confirm({
      title: "Run this rule live?",
      content:
        "This will apply REAL bid changes to every matched keyword. Make sure the rule's Action uses a small change (e.g. decrease 1%) and a min-bid floor. Continue?",
      okText: "Apply live",
      okButtonProps: { danger: true },
      cancelText: "Cancel",
      onOk: () => RunRuleNowAction(ruleId, "live"),
    });
  };

  const DeleteRule = async (id) => {
    const response = await MakeApiCall(
      `rule-management/master-rule/${id}`,
      `delete`,
      null,
      true
    );
    if (response?.status) {
      DisplayNotification("success", "Deleted", "Rule deleted successfully.");
      GetRuleManagementList(all_filters);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const UpdateAgencyRuleStatus = async (ruleName: string, newStatus: "ACTIVE" | "INACTIVE") => {
    setUpdatingRuleStatus(true);
    // optimistic update for immediate visual feedback
    setRuleList((prev: any[]) =>
      prev.map((r) => r.name === ruleName ? { ...r, rule_status: newStatus } : r)
    );
    const prevTokenType = localStorage.getItem("token_type");
    localStorage.setItem("token_type", "main_token");
    try {
      const response: any = await MakeApiCall(
        `agency/broadcast/rule/status?name=${encodeURIComponent(ruleName)}&status=${newStatus}`,
        "PUT",
        null,
        true
      );
      if (response?.status) {
        // silent server refresh to confirm state — no toast, no loading spinner
        const refreshResp: any = await MakeApiCall("agency/broadcast/applied-rules", "get", null, true);
        if (refreshResp?.status) {
          const d = refreshResp?.data as any;
          const list = Array.isArray(d?.data) ? d.data : Array.isArray(d) ? d : [];
          setRuleList(list);
        }
      } else {
        // revert optimistic update on failure
        setRuleList((prev: any[]) =>
          prev.map((r) =>
            r.name === ruleName
              ? { ...r, rule_status: newStatus === "ACTIVE" ? "INACTIVE" : "ACTIVE" }
              : r
          )
        );
        DisplayNotification("error", "Error", response?.message);
      }
    } finally {
      localStorage.setItem("token_type", prevTokenType ?? "");
      setUpdatingRuleStatus(false);
    }
  };

  const GetAgencyRuleDetails = async (ruleName: string, type: "view" | "edit" = "view") => {
    message.destroy();
    message.loading("Loading...", 0);
    const prevTokenType = localStorage.getItem("token_type");
    localStorage.setItem("token_type", "main_token");
    try {
      const response: any = await MakeApiCall(
        `agency/broadcast/rule/details?name=${encodeURIComponent(ruleName)}`,
        "get",
        null,
        true
      );
      message.destroy();
      if (response?.status) {
        const raw = response?.data as any;
        const d = raw?.data ?? raw;
        set_rule_details({
          ...(d?.master_rule ?? {}),
          sub_rule_list: d?.sub_rules ?? [],
          ad_type_variants: d?.ad_type_variants ?? [],
        });
        if (type === "edit") {
          setIsOpenRuleBookModal(true);
        } else {
          setIsOpenViewRuleModal(true);
        }
      } else {
        DisplayNotification("error", "Error", response?.message || "Could not load rule details.");
      }
    } finally {
      localStorage.setItem("token_type", prevTokenType ?? "");
    }
  };

  const DeleteAgencyRuleFromAll = async (ruleName: string) => {
    const prevTokenType = localStorage.getItem("token_type");
    localStorage.setItem("token_type", "main_token");
    try {
      const response: any = await MakeApiCall(
        `agency/broadcast/rule?name=${encodeURIComponent(ruleName)}`,
        "DELETE",
        null,
        true
      );
      if (response?.status) {
        DisplayNotification("success", "Deleted", `Rule "${ruleName}" removed from all clients.`);
        GetAgencyBroadcastRules();
      } else {
        DisplayNotification("error", "Error", response?.message);
      }
    } finally {
      localStorage.setItem("token_type", prevTokenType ?? "");
    }
  };

  const GetRuleDetailsData = async (id, type) => {
    const response = await MakeApiCall(
      `rule-management/get-rule/${id}`,
      `get`,
      null,
      true
    );
    if (response?.status) {
      message.destroy();
      const raw = response?.data as any;
      // Controller wraps: { success, message, data: { master_rule, sub_rules } }
      const d = raw?.data ?? raw;
      set_rule_details({
        ...(d?.master_rule ?? d),
        sub_rule_list: d?.sub_rules ?? d?.sub_rule_list ?? [],
      });
      // setIsOpenRuleBookModal(true);

      if (type === "edit") {
        setIsOpenRuleBookModal(true);
      } else {
        setIsOpenViewRuleModal(true);
      }
    } else {
      message.destroy();
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const columns = [
    {
      title: "#",
      width: 80,
      fixed: "left",
      render: (_, __, i) => {
        return (
          <span>
            {(all_filters?.page - 1) * all_filters?.["per-page"] + 1 + i}
          </span>
        );
      },
    },

    {
      title: "Rule Name",
      width: 240,
      render: (text) => {
        return (
          <span className="fw-bolder text-gray-900">
            {text?.name || "-"}
            <span className="text-muted fw-normal"> - {getAdTypeLabel(text?.description)}</span>
          </span>
        );
      },
    },

    // {
    //   title: "Rule Type",
    //   width: 100,
    //   render: (text) => (
    //     <div className="d-flex align-items-center">
    //       <Tag
    //         color={`${
    //           text?.rule_type === "bid"
    //             ? "blue"
    //             : text?.rule_type === "budget"
    //             ? "magenta"
    //             : "cyan"
    //         }`}
    //         style={{ textTransform: "capitalize" }}
    //       >
    //         {text?.rule_type?.split("_")?.join(" ") || "-"}
    //       </Tag>
    //     </div>
    //   ),
    // },

    // {
    //   title: "Campaigns",
    //   width: 300,
    //   render: (text) => {
    //     // if (text?.rule_type === "budget") {
    //     //   return (
    //     //     <div style={{ display: "flex", alignItems: "center" }}>
    //     //       <div className="two-line">
    //     //         {Object.values(text?.campaign_list?.[0]) || "-"}
    //     //       </div>

    //     //       <span
    //     //         className="ms-2 "
    //     //         onClick={() => {
    //     //           setSelectedCamp(text?.campaign_list || []);
    //     //           setCampaignView(true);
    //     //         }}
    //     //       >
    //     //         <i className="ki-outline ki-eye fs-3 text-dark" />
    //     //       </span>
    //     //     </div>
    //     //   );
    //     // }

    //     return (
    //       <div style={{ display: "flex", alignItems: "center" }}>
    //         <div className="two-line">
    //           {JSON.parse(text?.campaign_list || [])?.[0]?.campaign_name || "-"}
    //         </div>

    //         <span
    //           className="ms-2 cursor-pointer"
    //           onClick={() => {
    //             setSelectedCamp(JSON.parse(text?.campaign_list || []));
    //             setCampaignView(true);
    //           }}
    //         >
    //           <i className="ki-outline ki-eye fs-3 text-gray-700" />
    //         </span>
    //       </div>
    //     );
    //   },
    // },

    {
      title: "Rule Status",
      width: 140,
      render: (text) => {
        // Manual rules never run on the schedule, so the Active/Inactive toggle is
        // meaningless for them — show a single on-demand "Run" trigger that applies
        // real bid changes (behind a confirmation dialog).
        if (text?.rule_mode === "manual") {
          const busy = runningRuleId === text?.id;
          return (
            <button
              type="button"
              title="Run now, applies real bid changes to matched keywords (asks for confirmation)."
              disabled={busy}
              className="btn btn-sm btn-primary d-inline-flex align-items-center"
              onClick={() => {
                if (!busy) confirmRunLive(text?.id);
              }}
            >
              {busy ? (
                <>
                  <span className="spinner-border spinner-border-sm align-middle me-2" />
                  Running...
                </>
              ) : (
                <>
                  <i className="ki-outline ki-rocket fs-5 me-1" />
                  Run
                </>
              )}
            </button>
          );
        }
        return (
          <Switch
            disabled={updatingRuleStatus}
            checked={text?.rule_status === "ACTIVE" ? true : false}
            onChange={(e) => {
              console.log(e);
              setUpdatingRuleStatus(true);
              UpdateRuleStatusAction(text?.id, {
                rule_status:
                  text?.rule_status === "ACTIVE" ? "INACTIVE" : "ACTIVE",
              });
              setRuleList((prev) => {
                return prev.map((item) => {
                  if (item?.id === text?.id) {
                    return {
                      ...item,
                      rule_status:
                        text?.rule_status === "ACTIVE" ? "INACTIVE" : "ACTIVE",
                    };
                  }
                  return item;
                });
              });
            }}
          />
        );
      },
    },
    // {
    //   title: "Status",

    //   render: (text) => {
    //     if (
    //       text?.rule_type === "Search Term Management" ||
    //       text?.rule_type === "Bid Management" ||
    //       text?.rule_type === "bid" ||
    //       text?.rule_type === "search_term"
    //     ) {
    //       return;
    //     }

    //     return (
    //       <>
    //         <label
    //           onChange={() => {
    //             message.destroy();

    //             message.loading("Updating...", 0);

    //             UpdateRuleStatusAction(text?.id, {
    //               rule_status:
    //                 text?.rule_status === "ACTIVE" ? "INACTIVE" : "ACTIVE",
    //             });

    //             setRuleList((prev) => {
    //               return prev.map((item) => {
    //                 if (item.id === text?.id) {
    //                   return {
    //                     ...item,

    //                     rule_status:
    //                       text?.rule_status === "ACTIVE"
    //                         ? "INACTIVE"
    //                         : "ACTIVE",
    //                   };
    //                 }

    //                 return item;
    //               });
    //             });
    //           }}
    //         >
    //           <input
    //             defaultValue="on"
    //             name="dummy"
    //             type="checkbox"
    //             className="bubble"
    //             checked={text?.rule_status === "ACTIVE"}
    //           />
    //         </label>
    //       </>
    //     );
    //   },
    // },

    // {
    //   title: "Scheduled",
    //   width: 150,
    //   render: (text) => {
    //     if (!text?.next_execution_time) {
    //       return "-";
    //     }

    //     return (
    //       <span>
    //         {dayjs(parseInt(text?.next_execution_time) * 1000).format(
    //           "MMM DD, YYYY"
    //         )}
    //       </span>
    //     );
    //   },
    // },

    {
      // Last and next run (lib/run-info.ts): a run that changes nothing leaves no log row.
      title: "Runs",
      width: 300,
      render: (text) => {
        const last = lastRunText(text);
        return (
          <div className="d-flex flex-column fs-7" style={{ lineHeight: 1.5 }}>
            <span><span className="text-muted">Last run: </span>{last.line}</span>
            {last.detail && <span className="text-warning">{last.detail}</span>}
            <span><span className="text-muted">Next run: </span>{nextRunText(text)}</span>
          </div>
        );
      },
    },
    {
      title: "Action Log",
      width: 150,
      render: (text) => (
        <span
          style={{ cursor: "pointer" }}
          onClick={() => {
            setSelectedActionLog({
              ...text,
              type_action: "master",
            });
            setActionLogView(true);
          }}
        >
          <i className="fas fa-history text-primary fs-3" />
        </span>
      ),
    },
    {
      title: "Created at",
      width: 150,
      render: (text) => {
        if (!text?.created_at) return "-";
        const n = parseInt(text.created_at);
        // MySQL coerces NOW() into a BIGINT as YYYYMMDDHHMMSS (14 digits);
        // proper Unix-second timestamps are 10 digits.
        const d = String(Math.abs(n)).length >= 14
          ? dayjs(String(n), "YYYYMMDDHHmmss")
          : dayjs(n * 1000);
        return <span>{d.isValid() ? d.format("MMM DD, YYYY") : "-"}</span>;
      },
    },
    {
      title: "Updated at",
      width: 150,
      render: (text) => {
        if (!text?.updated_at) return "-";
        const n = parseInt(text.updated_at);
        const d = String(Math.abs(n)).length >= 14
          ? dayjs(String(n), "YYYYMMDDHHmmss")
          : dayjs(n * 1000);
        return <span>{d.isValid() ? d.format("MMM DD, YYYY") : "-"}</span>;
      },
    },
    {
      title: "Action",
      width: 150,
      render: (text) => (
        <>
          <span
            className="btn btn-icon bg-light btn-active-color-success btn-sm me-2"
            onClick={() => {
              message.destroy();
              message.loading("Loading...", 0);
              GetRuleDetailsData(text?.id, "edit");
            }}
          >
            <i className="ki-outline ki-pencil fs-2 text-success" />
          </span>{" "}
          <span
            className="btn btn-icon bg-light btn-active-color-success btn-sm me-2"
            onClick={() => {
              message.destroy();
              message.loading("Loading...", 0);
              GetRuleDetailsData(text?.id, "view");
            }}
          >
            <i className="ki-outline ki-eye fs-2 text-primary" />
          </span>
          <Popconfirm
            title="Delete Rule"
            description="Are you sure you want to delete this rule? This cannot be undone."
            okText="Delete"
            okButtonProps={{ danger: true }}
            cancelText="Cancel"
            onConfirm={() => DeleteRule(text?.id)}
          >
            <span className="btn btn-icon bg-light btn-active-color-danger btn-sm">
              <i className="ki-outline ki-trash fs-2 text-danger" />
            </span>
          </Popconfirm>
        </>
      ),
    },
  ];

  const agencyColumns = [
    {
      title: "#",
      width: 80,
      fixed: "left",
      render: (_, __, i) => (all_filters?.page - 1) * all_filters?.["per-page"] + 1 + i,
    },
    {
      title: "Rule Name",
      width: 220,
      render: (text) => (
        <span className="fw-bolder text-gray-900">{text?.name || "-"}</span>
      ),
    },
    {
      title: "Clients",
      width: 120,
      render: (text) => (
        <button
          type="button"
          className="btn btn-sm btn-light-primary d-inline-flex align-items-center"
          onClick={() => {
            setSelectedRuleForClients(text?.name);
            setShowRuleClientsModal(true);
          }}
        >
          <i className="ki-outline ki-people fs-5 me-1" />
          {text?.client_count ?? 0}
        </button>
      ),
    },
    {
      title: "Status",
      width: 120,
      render: (text) => {
        if (text?.rule_mode === "manual") {
          return <span className="badge badge-secondary">Manual</span>;
        }
        return (
          <Switch
            disabled={updatingRuleStatus}
            checked={text?.rule_status === "ACTIVE"}
            onChange={(checked) =>
              UpdateAgencyRuleStatus(text?.name, checked ? "ACTIVE" : "INACTIVE")
            }
          />
        );
      },
    },
    {
      title: "Action",
      width: 140,
      render: (text) => (
        <>
          <span
            className="btn btn-icon bg-light btn-active-color-success btn-sm me-2"
            title="Edit rule, changes re-broadcast to every client that has it"
            onClick={() => GetAgencyRuleDetails(text?.name, "edit")}
          >
            <i className="ki-outline ki-pencil fs-2 text-success" />
          </span>
          <span
            className="btn btn-icon bg-light btn-active-color-primary btn-sm me-2"
            title="View rule details"
            onClick={() => GetAgencyRuleDetails(text?.name, "view")}
          >
            <i className="ki-outline ki-eye fs-2 text-primary" />
          </span>
          <Popconfirm
            title="Delete from All Clients"
            description={`Remove rule "${text?.name}" from all ${text?.client_count ?? 0} client(s)? This cannot be undone.`}
            okText="Delete"
            okButtonProps={{ danger: true }}
            cancelText="Cancel"
            onConfirm={() => DeleteAgencyRuleFromAll(text?.name)}
          >
            <span
              className="btn btn-icon bg-light btn-active-color-danger btn-sm"
              title="Delete from all clients"
            >
              <i className="ki-outline ki-trash fs-2 text-danger" />
            </span>
          </Popconfirm>
        </>
      ),
    },
  ];

  const onPageNo = (e) => {
    set_all_filters({ ...all_filters, page: e });
    setLoading(true);
    if (isAgency) {
      GetAgencyBroadcastRules();
    } else {
      GetRuleManagementList({ ...all_filters, page: e, "per-page": all_filters?.["per-page"] });
    }
  };

  const onPerPage = (e) => {
    set_all_filters({ ...all_filters, page: 1, "per-page": e });
    setLoading(true);
    if (isAgency) {
      GetAgencyBroadcastRules();
    } else {
      GetRuleManagementList({ ...all_filters, page: 1, "per-page": e });
    }
  };

  const GetAdGroupList = async (campaign_list, marketplace_id) => {
    const data = {
      marketplace_id: marketplace_id,
      listing_type: "manual_campaign", // all_campaign, manual_campaign
      campaign_list: campaign_list,
    };
    const response = await MakeApiCall(
      `advertising/get-ad-group-list`,
      `post`,
      data,
      true
    );
    if (response?.status) {
      // get-ad-group-list returns { success, message, data: [...] }, and MakeApiCall
      // unwraps only one level — so response.data is that OBJECT, not the array.
      // Calling .map on it threw "response?.data?.map is not a function" on every
      // campaign selection, which killed the ad-group dropdown. Same normalisation
      // as GetPortfolioList above, and it still accepts the bare array older builds
      // returned.
      const raw = response?.data as any;
      const list: any[] = Array.isArray(raw) ? raw : raw?.data || [];
      const data = list.map((d) => {
        const newObj = d?.ad_group_list?.map((al) => {
          return {
            ...al,
            campaign_name: d?.campaign_name,
            campaign_type: d?.campaign_type,
          };
        });
        return newObj;
      });
      const adGroupList = data?.flat();
      setAdGroupList(adGroupList || []);
    } else {
      // DisplayNotification("error", "Error", response?.message);
    }
  };

  const GetAllKeywordList = async (campaignIds) => {
    const cId = campaignIds?.map((d) => d?.campaign_id);
    const response = await MakeApiCall(
      `day-parting/get-keyword-list`,
      `POST`,
      {
        type: 'ad_group',
        campaign_ids: cId,
        campaign_type: 'SPONSORED_PRODUCTS',
        keyword_type: ['BROAD', 'PHRASE', 'EXACT'],
      },
      true
    );
    if (response?.status) {
      const raw = response?.data as any;
      setKeywordList(Array.isArray(raw) ? raw : (raw?.data ?? raw?.records ?? []));
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };
  return (
    <>
      <div className="container-fluid" id="kt_content_container">
        {/* Tab toggle */}
        <div style={{ marginBottom: "16px" }}>
          <div
            style={{
              display: "inline-flex",
              background: "var(--color-surface-raised)",
              borderRadius: "10px",
              padding: "4px",
              border: "1px solid var(--color-border)",
              gap: "2px",
            }}
          >
            {TABS.map((tab) => (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                style={{
                  padding: "7px 22px",
                  borderRadius: "7px",
                  border: "none",
                  fontSize: "13px",
                  fontWeight: 600,
                  cursor: "pointer",
                  transition: "all 0.18s",
                  background:
                    activeTab === tab.key
                      ? "var(--color-primary)"
                      : "transparent",
                  color:
                    activeTab === tab.key
                      ? "#fff"
                      : "var(--color-text-secondary)",
                }}
              >
                {tab.label}
                {(tab as { beta?: boolean }).beta && <BetaBadge />}
              </button>
            ))}
          </div>
        </div>

        {activeTab === "ai-strategies" && <AiStrategies embedded />}

        {activeTab === "stock-rules" && <InventoryGuard embedded />}

        {activeTab === "rule-book" && <div className="row gy-5 g-xl-5">
          {!isAgency && (
            <div className="col-xxl-12">
              <StrategyOverlaps
                marketplaceId={selected_marketplace}
                refreshKey={ruleList}
                onChanged={() => { setLoading(true); GetRuleManagementList(all_filters); }}
                page="rules"
              />
            </div>
          )}
          {owner.modal}
          <div className="col-xxl-12">
            <div className="card card-xxl-stretch mb-5 mb-xl-8">
              <div className="card-header border-0">
                <div className="d-flex flex-stack flex-wrap gap-4">
                  <div className="position-relative mr-4">
                    <Input
                      style={{ width: "250px" }}
                      prefix={
                        <i className="ki-outline ki-magnifier text-gray-800 fs-1"></i>
                      }
                      placeholder="Search by Rule name"
                      size="large"
                      value={all_filters?.name}
                      onChange={(e) => {
                        set_all_filters({
                          ...all_filters,
                          name: e.target.value,
                        });
                      }}
                      onPressEnter={(e) => {
                        if (isAgency) return;
                        const apiObj = {
                          ...all_filters,
                          page: 1,
                          "per-page": DefaultPerPage,
                          name: (e.target as HTMLInputElement).value,
                        };
                        setLoading(true);
                        GetRuleManagementList(apiObj);
                      }}
                    />
                  </div>
                </div>
                <div className="card-toolbar">
                  {!isAgency && (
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
                  )}
                  <button
                    className="btn  fs-7 btn-primary fw-bold"
                    onClick={() => {
                      setIsOpenRuleBookModal(true);
                    }}
                  >
                    Add Rule Book
                  </button>
                </div>
              </div>

              <div className="card-body py-2 main-box">
                <div className="alert alert-warning py-2 px-4 mb-3 fs-7" style={{ borderRadius: 6 }}>
                  <i className="ki-outline ki-information-5 fs-5 me-2 text-warning" />
                  {isAgency
                    ? <>This list shows rules you have <strong>broadcast to your clients</strong>. Click <strong>Clients</strong> to see per-client status. AI Strategy rules are managed under the <strong>AI Strategies</strong> tab.</>
                    : <>This list shows only your <strong>manually created rules</strong>. AI Strategy rules (applied from presets) are managed under the <strong>AI Strategies</strong> tab.</>
                  }
                </div>
                <div className="table-responsive">
                  {loading ? (
                    <NoDataTable columns={isAgency ? agencyColumns : columns} type="loading" />
                  ) : ruleList?.length > 0 ? (
                    <EsfTable
                      columns={isAgency ? agencyColumns : columns}
                      sticky={{
                        offsetHeader: "10px",
                      }}
                      scroll={{
                        x: "max-content",
                        y: "calc(100vh - 270px)",
                      }}
                      fixed={true}
                      dataSource={ruleList}
                      rowKey={(record: any) => record.id != null ? String(record.id) : (record.name ?? 'row')}
                      loading={loading}
                      pagination={false}
                    />
                  ) : (
                    <>
                      <NoDataTable columns={isAgency ? agencyColumns : columns} type="no-data" />
                    </>
                  )}
                </div>
                <Pagination
                  loading={loading || ruleList?.length === 0}
                  pageSize={all_filters?.["per-page"]}
                  page={all_filters?.page}
                  totalPage={totalPage}
                  onPerPage={onPerPage}
                  onPageNo={onPageNo}
                />
              </div>
            </div>
          </div>
        </div>}

        {campaignView && (
          <CampaignModal
            selectedCamp={selectedCamp}
            show={campaignView}
            onHide={() => setCampaignView(false)}
          />
        )}
        {actionLogView && (
          <ActionLogModal
            show={actionLogView}
            selectedActionLog={selectedActionLog}
            onHide={() => {
              setActionLogView(false);
              setSelectedActionLog({});
            }}
            selectedMarketplace={selected_marketplace}
            currencySign={currency_list?.[selected_marketplace] || selected_currency_sign}
          />
        )}

        {isOpenRuleBookModal && (
          <AddRuleBookModal
            show={isOpenRuleBookModal}
            onHide={() => {
              set_rule_details({});
              setIsOpenRuleBookModal(false);
            }}
            isAgencyBroadcast={contextValue?.data?.user_type == 2}
            campaign_list={allCampaignList}
            adGroupList={adGroupList}
            keywordList={keywordList}
            dropdownList={dropdownList}
            currencySign={selected_currency_sign}
            selectedMarketplace={selected_marketplace}
            rule_details={rule_details}
            portfolioList={portfolioList}
            onAdTypeChange={(adType) =>
              GetCampaignList(selected_marketplace, adType)
            }
            onSuccess={() => {
              set_rule_details({});
              setIsOpenRuleBookModal(false);
              setLoading(true);
              if (isAgency) {
                GetAgencyBroadcastRules();
              } else {
                GetRuleManagementList(all_filters);
              }
            }}
          />
        )}

        {showRuleClientsModal && (
          <RuleClientsModal
            show={showRuleClientsModal}
            ruleName={selectedRuleForClients}
            onHide={() => {
              setShowRuleClientsModal(false);
              setSelectedRuleForClients(null);
            }}
          />
        )}

        {isOpenViewRuleModal && (
          <ViewRule
            data={rule_details}
            show={isOpenViewRuleModal}
            onHide={() => {
              set_rule_details({});
              setIsOpenViewRuleModal(false);
            }}
          />
        )}
      </div>
    </>
  );
};

export default RuleBook;
