import {
  Alert,
  Collapse,
  DatePicker,
  Input,
  message,
  Popover,
  Radio,
  Select,
  Space,
  Tag,
} from "antd";
import dayjs from "dayjs";
import React, { useEffect, useMemo, useState } from "react";
import { Modal } from "react-bootstrap";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { useStrategyOwner, withOwnerChoice } from "../../ai-strategies/lib/strategy-conflict-modal";
import { withoutPickedCampaigns } from "../../ai-strategies/lib/strategy-conflict";
import { clashingOwners, ownerTag, useCampaignOwners } from "../../ai-strategies/lib/campaign-owners";
import { DateFormat, DisplayNotification } from "../../../../config";
import {
  ruleCampaignDD,
  ruleKeywordDD,
  rulePortfolioDD,
} from "../../../../config/select-dropdown-list";
import { metrics_filter } from "../../../../config";

// The API may return these fields either as JSON strings (legacy) or as already
// parsed objects/arrays (current Node backend). Parse only when it's a string;
// otherwise pass the value through. Falls back safely on malformed/empty data.
const parseMaybe = (val, fallback) => {
  if (val === null || val === undefined || val === "") return fallback;
  if (typeof val === "string") {
    try {
      return JSON.parse(val);
    } catch {
      return fallback;
    }
  }
  return val;
};

// Normalizes a value that may be a legacy raw scalar (rules saved before multi-select match-type
// support existed) or an already-array value (saved after) into a plain array. Unlike parseMaybe,
// a JSON.parse failure means "this is an old single value" — it gets wrapped, never dropped to
// the fallback. Used for keyword-harvesting's match-type fields specifically.
const toArray = (val) => {
  if (Array.isArray(val)) return val;
  if (val === null || val === undefined || val === "") return [];
  if (typeof val === "string") {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed;
    } catch {
      // not JSON — a legacy scalar value, fall through to wrap it below
    }
    return [val];
  }
  return [val];
};

function AddRuleBookModal(props) {
  const owner = useStrategyOwner();
  const {
    show,
    onHide,
    isAgencyBroadcast = false,
    campaign_list: campaign_list_raw,
    adGroupList,
    keywordList,
    dropdownList,
    currencySign,
    selectedMarketplace,
    rule_details,
    onSuccess,
    portfolioList,
    onAdTypeChange,
  } = props;
  const campaign_list: any[] = Array.isArray(campaign_list_raw) ? campaign_list_raw : [];
  const { Panel } = Collapse;
  const [sending, setSending] = useState(false);
  const [CollapseKey, setCollapseKeyChange] = useState("");
  const [delete_sub_rules, set_delete_sub_rules] = useState([]);
  const [isOpenMetricsPopover, setIsOpenMetricsPopover] = useState("");
  const [isOpenRuleFilter, setIsOpenRuleFilter] = useState(false);
  const [targetList, setTargetList] = useState([]);
  const defaultData = {
    id: 0,
    rule_name: "",
    rule_status: "ACTIVE",
    rule_type: null,
    filtered_by: {} as Record<string, any>,
    bid_change_type: null, // then section
    bid_value: "", // then section
    max_bid: "", // then section
    criteria: [
      {
        attribute: null,
        measurement_type: null, // aveg, total
        operator: null,
        value: null,
      },
    ],
    // Carried through so editing a rule cannot drop it. Set by the Stock Rules
    // tab, which is where a product-scoped rule is created.
    asin_included: [] as string[],
    // search_term (keyword harvesting) fields
    negative_criteria: [] as any[],
    move_to_negative_targeting_type: [] as string[], // multi-select: one or more NEGATIVE_EXACT/NEGATIVE_PHRASE
    move_to_negative_targeting_ids: [] as any[],
    time_periods: {
      type: "date_range", // date_range, lookback_period, month_to_date, week_to_date
      days: null,
      delay_days: null,
      start_date: dayjs(),
      end_date: dayjs().add(30, "day"),
    },
    exclude_campaigns: [],
  };
  const [details, setDetails] = useState({
    marketplace_id: selectedMarketplace,
    name: "",
    advertising_type: "SPONSORED_PRODUCTS", // SP (default) | SB | SD, single for normal users
    // Default to SP-only even for agency broadcast — pre-selecting all three ad types locked
    // Rule Type to "Bid" from the moment the modal opened (see hasNonSp below), making the field
    // look unclickable. Agencies can still opt into SB/SD explicitly via the Ad Type field.
    advertising_types: isAgencyBroadcast ? ["SPONSORED_PRODUCTS"] : [] as string[], // multi-select for agency broadcast
    rule_type: null as string | null, // bid | search_term | budget
    rule_mode: null, // auto-run, manual
    schedule_type: null,
    schedule_day: null,
    schedule_day_name: null,
    schedule_week_days: null,
    rule_status: "ACTIVE",
    // campaign_list: [],
  });

  // Campaigns an AI strategy (or Autopilot) already sets the bids of. A bid sub-rule is not
  // pre-filled with them (it used to take every campaign, and saving then asked about each);
  // the list shows where they are, Autopilot's cannot be picked, the others can be added by
  // hand and saving asks which should control their bids. Other rule types are not affected.
  const owners = useCampaignOwners(show && !isAgencyBroadcast ? selectedMarketplace : undefined);
  // Worked out once per owners read, not per campaign on every render (laggy with 1,000+ campaigns).
  const aiOwnerMap = useMemo(() => {
    const m = new Map<string, ReturnType<typeof clashingOwners>>();
    for (const id of Object.keys(owners)) {
      const list = clashingOwners(owners, id, "rule");
      if (list.length) m.set(id, list);
    }
    return m;
  }, [owners]);
  const aiOwners = (id) => aiOwnerMap.get(String(id)) ?? [];
  const setsBidsHere = (scope, ruleType = details?.rule_type) =>
    !isAgencyBroadcast && ruleType === "bid" && !["campaigns", "portfolios", "products"].includes(scope);
  const prefillCampaigns = (scope, ruleType = details?.rule_type) =>
    campaign_list
      .filter((c) => !setsBidsHere(scope, ruleType) || !aiOwners(c?.campaign_id).length)
      .map((c) => ({ campaign_id: c?.campaign_id, campaign_name: c?.campaign_name, campaign_type: c?.campaign_type }));
  const aiOwnedCount = useMemo(
    () => (aiOwnerMap.size ? campaign_list.filter((c) => aiOwnerMap.has(String(c?.campaign_id))).length : 0),
    [aiOwnerMap, campaign_list],
  );
  // For agency broadcast: any non-SP type selected → bid-only mode
  const hasNonSp = isAgencyBroadcast
    ? details.advertising_types.some((t) => t !== "SPONSORED_PRODUCTS")
    : details.advertising_type !== "SPONSORED_PRODUCTS";

  /**
   * Metrics offered for a sub-rule scope.
   *
   * The API marks any attribute that only one scope can compute (`scoped_attributes`).
   * A scope with its own list gets exactly that list and nothing else; every other
   * scope gets the attributes no scope has claimed. Offering a metric the executor
   * for that scope never computes would let someone build a rule that looks valid
   * and then silently never fires — the hardest kind of bug for a seller to see.
   *
   * An older backend sends no `scoped_attributes`, in which case nothing is claimed
   * and every scope sees the full list, exactly as before.
   */
  const attributeOptionsFor = (scope) => {
    const all = dropdownList?.attributes || [];
    const scoped = dropdownList?.scoped_attributes || {};
    const own = scoped?.[scope];
    if (own?.length) return all.filter((a) => own.includes(a?.key));
    const claimed = new Set(Object.values(scoped).flat());
    return all.filter((a) => !claimed.has(a?.key));
  };

  const [basicInfo, setBasicInfo] = useState([defaultData]);
  // Each sub-rule's picked campaigns as a Set, for the campaign options (one lookup per option).
  const pickedIds = useMemo(
    () => basicInfo.map((b) => new Set<string>((b?.filtered_by?.campaign_list || []).map((x) => String(x?.campaign_id)))),
    [basicInfo],
  );
  /**
   * What the chosen schedule actually does, in words, under the fields.
   *
   * These options were stored but never acted on for a long time; the sentence is
   * here so the promise on screen and the behaviour can be checked against each
   * other at a glance.
   */
  const scheduleSummary = () => {
    if (details?.schedule_type === "daily") {
      return "Runs once a day, after the daily Amazon data sync.";
    }
    if (details?.schedule_type !== "custom_schedule") return "";

    const n = Number(details?.schedule_day);
    const unit = details?.schedule_day_name;

    if (unit === "days") {
      if (!n || n <= 1) return "Runs once a day.";
      return `Runs once every ${n} days, counted from its last run.`;
    }
    if (unit === "weeks") {
      const days = (details?.schedule_week_days as string[] | null) || [];
      if (!days.length) return "Pick at least one day, or it will run every day.";
      const named = days
        .map((day) => String(day).charAt(0).toUpperCase() + String(day).slice(1))
        .join(", ");
      if (!n || n <= 1) return `Runs on ${named}, every week.`;
      return `Runs on ${named}, every ${n} weeks, counted from the week the rule is created.`;
    }
    return "";
  };

  useEffect(() => {
    const newArray = campaign_list.map((d) => {
      return {
        campaign_type: d?.campaign_type,
        campaign_id: d?.campaign_id,
      };
    });
    GetAllTargetList(newArray);
    if (rule_details?.id) {
      // console.log("rule_details", rule_details);
      const newData = {
        marketplace_id: selectedMarketplace,
        name: rule_details?.name,
        // SB/SD rules carry their ad type in the master description JSON ({ad_type}); SP rules
        // have a plain/empty description → default SP.
        advertising_type: (() => {
          try { return JSON.parse(rule_details?.description || "{}")?.ad_type || "SPONSORED_PRODUCTS"; }
          catch { return "SPONSORED_PRODUCTS"; }
        })(),
        rule_type: rule_details?.rule_type ?? null,
        rule_mode: rule_details?.rule_mode, // auto-run, manual
        schedule_type: rule_details?.schedule_type,
        schedule_day: rule_details?.schedule_day,
        schedule_day_name: rule_details?.schedule_day_name,
        schedule_week_days: rule_details?.schedule_week_days,
        rule_status: rule_details?.rule_status,
        // Prefill with the ad types this broadcast rule actually covers (one master_rule_data
        // row per ad type — see ad_type_variants from getRuleDetails), not a blind "select all".
        advertising_types: isAgencyBroadcast
          ? (Array.isArray(rule_details?.ad_type_variants) && rule_details.ad_type_variants.length > 0
              ? rule_details.ad_type_variants.map((v: any) => v.advertising_type)
              : [
                  (() => {
                    try { return JSON.parse(rule_details?.description || "{}")?.ad_type || "SPONSORED_PRODUCTS"; }
                    catch { return "SPONSORED_PRODUCTS"; }
                  })(),
                ])
          : ([] as string[]),
        // campaign_list: JSON.parse(rule_details?.campaign_list),
      };
      setDetails({
        ...newData,
      });

      const data = rule_details?.sub_rule_list?.map((d) => {
        const filteredBy = parseMaybe(d?.filtered_by, {});
        // Scoped to search_term rows only — a BID rule scoped to specific keywords has its
        // OWN unrelated single-select `filtered_by.keyword_match_type` (which existing keyword
        // match types the rule targets, not which to harvest as); normalizing that one into an
        // array would break its single-select prefill.
        if (d?.rule_type === "search_term" && filteredBy && typeof filteredBy === "object" && !Array.isArray(filteredBy)) {
          filteredBy.keyword_match_type = toArray(filteredBy.keyword_match_type);
        }
        return {
          id: d?.id,
          rule_name: d?.rule_name,
          rule_status: d?.rule_status,
          rule_type: d?.rule_type,
          filtered_by: filteredBy,
          bid_change_type: d?.bid_change_type, // then section
          bid_value: d?.bid_value, // then section
          max_bid: d?.max_bid, // then section
          criteria: parseMaybe(d?.criteria, []),
          asin_included: parseMaybe(d?.asin_included, []),
          // search_term (keyword harvesting) fields
          negative_criteria: parseMaybe(d?.negative_criteria, []),
          move_to_negative_targeting_type: toArray(d?.move_to_negative_targeting_type),
          move_to_negative_targeting_ids: parseMaybe(d?.move_to_negative_targeting_ids, []),
          time_periods: parseMaybe(d?.time_periods, {}),
          exclude_campaigns: parseMaybe(d?.exclude_campaigns, []),
        };
      });
      if (data?.length > 0) {
        setBasicInfo(data);
      } else {
        setBasicInfo([defaultData]);
      }
    } else {
      setDetails({
        ...details,
      });
      const newlist = campaign_list?.map((d) => {
        return {
          campaign_id: d?.campaign_id,
          campaign_name: d?.campaign_name,
          campaign_type: d?.campaign_type,
        };
      });
      const campaignData = { campaign_list: newlist };

      const updatedData = {
        ...basicInfo?.[0],
        filtered_by: {
          ...basicInfo?.[0]?.filtered_by,
          ...campaignData,
        },
      };
      setBasicInfo([updatedData]);
    }
  }, [rule_details]);

  // console.log("rule_details", rule_details);
  const updateRuleNameByIndex = (index, newRuleName) => {
    // Create a copy of the basicInfo array to avoid mutating state directly
    const updatedBasicInfo = [...basicInfo];

    // Check if the index is within bounds
    if (index >= 0 && index < updatedBasicInfo.length) {
      updatedBasicInfo[index].rule_name = newRuleName;

      // Update the state with the new array
      setBasicInfo(updatedBasicInfo);
    } else {
      console.error(`Invalid index: ${index}`);
    }
  };
  const updateRuleTypeByIndex = (index, newRuleName) => {
    // Create a copy of the basicInfo array to avoid mutating state directly
    const updatedBasicInfo = [...basicInfo];

    // Check if the index is within bounds
    if (index >= 0 && index < updatedBasicInfo.length) {
      updatedBasicInfo[index].rule_type = newRuleName;

      // Update the state with the new array
      setBasicInfo(updatedBasicInfo);
    } else {
      console.error(`Invalid index: ${index}`);
    }
  };
  const updateFilterByIndex = (index, list) => {
    // Create a copy of the basicInfo array to avoid mutating state directly
    const updatedBasicInfo = [...basicInfo];

    // Check if the index is within bounds
    if (index >= 0 && index < updatedBasicInfo.length) {
      updatedBasicInfo[index].filtered_by = {
        ...updatedBasicInfo[index].filtered_by,
        ...list,
      };
      // Update the state with the new array
      setBasicInfo(updatedBasicInfo);
    } else {
      console.error(`Invalid index: ${index}`);
    }
  };
  const updateAttribute = (gIndex, index, newValue) => {
    // Clone the existing basicInfo array
    const updatedBasicInfo = [...basicInfo];

    // Update the 'attribute' field in the first criteria object
    updatedBasicInfo[gIndex].criteria[index].attribute = newValue;

    // Update the state with the modified array
    setBasicInfo(updatedBasicInfo);
  };
  const updateMeasurementType = (gIndex, index, newValue) => {
    // Clone the existing basicInfo array
    const updatedBasicInfo = [...basicInfo];

    // Update the 'attribute' field in the first criteria object
    updatedBasicInfo[gIndex].criteria[index].measurement_type = newValue;

    // Update the state with the modified array
    setBasicInfo(updatedBasicInfo);
  };
  const updateOperator = (gIndex, index, newValue) => {
    // Clone the existing basicInfo array
    const updatedBasicInfo = [...basicInfo];

    // Update the 'operator' field in the first criteria object
    updatedBasicInfo[gIndex].criteria[index].operator = newValue;

    // Update the state with the modified array
    setBasicInfo(updatedBasicInfo);
  };
  const updateValue = (gIndex, index, newValue) => {
    // Clone the existing basicInfo array
    const updatedBasicInfo = [...basicInfo];

    // Update the 'value' field in the first criteria object
    updatedBasicInfo[gIndex].criteria[index].value = newValue;

    // Update the state with the modified array
    setBasicInfo(updatedBasicInfo);
  };
  const addCriteria = (index) => {
    const newCriteria = {
      attribute: null,
      measurement_type: null, // aveg, total
      operator: null,
      value: null,
    };

    // Clone the existing basicInfo array
    const updatedBasicInfo = [...basicInfo];

    // Add the new criteria object to the cloned array
    updatedBasicInfo[index].criteria.push(newCriteria);

    // Update the state with the modified array
    setBasicInfo(updatedBasicInfo);
  };
  const removeCriteria = (gIndex, index) => {
    // Clone the existing basicInfo array
    const updatedBasicInfo = [...basicInfo];

    // Remove the criteria object at the specified index
    updatedBasicInfo[gIndex].criteria.splice(index, 1);

    // Update the state with the modified array
    setBasicInfo(updatedBasicInfo);
  };

  // ── search_term (keyword harvesting) specific handlers ──
  // Generic setter for a top-level sub-rule field (match type is stored inside filtered_by).
  const updateSubRuleField = (gIndex, key, value) => {
    setBasicInfo((prev) =>
      prev.map((d, i) => (i === gIndex ? { ...d, [key]: value } : d))
    );
  };
  const emptyCondition = () => ({
    attribute: null,
    measurement_type: null,
    operator: null,
    value: null,
  });
  // Toggle the separate negative-keyword criteria on/off (seeds one empty row when enabled).
  const toggleNegativeCriteria = (gIndex, enabled) => {
    setBasicInfo((prev) =>
      prev.map((d, i) =>
        i === gIndex
          ? { ...d, negative_criteria: enabled ? [emptyCondition()] : [] }
          : d
      )
    );
  };
  const updateNegCriteriaField = (gIndex, index, field, value) => {
    setBasicInfo((prev) =>
      prev.map((d, i) => {
        if (i !== gIndex) return d;
        const list = [...(d?.negative_criteria || [])];
        list[index] = { ...list[index], [field]: value };
        return { ...d, negative_criteria: list };
      })
    );
  };
  const addNegCriteria = (gIndex) => {
    setBasicInfo((prev) =>
      prev.map((d, i) =>
        i === gIndex
          ? { ...d, negative_criteria: [...(d?.negative_criteria || []), emptyCondition()] }
          : d
      )
    );
  };
  const removeNegCriteria = (gIndex, index) => {
    setBasicInfo((prev) =>
      prev.map((d, i) => {
        if (i !== gIndex) return d;
        const list = [...(d?.negative_criteria || [])];
        list.splice(index, 1);
        return { ...d, negative_criteria: list };
      })
    );
  };
  const updateBidChangeType = (gIndex, change_type) => {
    setBasicInfo((prevBasicInfo) => {
      // Create a copy of the previous state
      const updatedBasicInfo = [...prevBasicInfo];

      // Update the max_bid in the first element of the array (assuming you want to update the first element)
      updatedBasicInfo[gIndex].bid_change_type = change_type;

      // Return the updated state
      return updatedBasicInfo;
    });
  };
  const updateBidChangeValue = (gIndex, value) => {
    setBasicInfo((prevBasicInfo) => {
      // Create a copy of the previous state
      const updatedBasicInfo = [...prevBasicInfo];

      // Update the max_bid in the first element of the array (assuming you want to update the first element)
      updatedBasicInfo[gIndex].bid_value = value;

      // Return the updated state
      return updatedBasicInfo;
    });
  };
  const updateBidMinMaxValue = (gIndex, value) => {
    setBasicInfo((prevBasicInfo) => {
      // Create a copy of the previous state
      const updatedBasicInfo = [...prevBasicInfo];

      // Update the max_bid in the first element of the array (assuming you want to update the first element)
      updatedBasicInfo[gIndex].max_bid = value;

      // Return the updated state
      return updatedBasicInfo;
    });
  };
  const updateTimePeriodsStartDate = (gIndex, date) => {
    setBasicInfo((prevBasicInfo) => {
      const updatedBasicInfo = [...prevBasicInfo];
      updatedBasicInfo[gIndex].time_periods.start_date = date;
      return updatedBasicInfo;
    });
  };
  const updateTimePeriodsEndDate = (gIndex, date) => {
    setBasicInfo((prevBasicInfo) => {
      const updatedBasicInfo = [...prevBasicInfo];
      updatedBasicInfo[gIndex].time_periods.end_date = date;
      return updatedBasicInfo;
    });
  };
  const updateRunEvery = (gIndex, type, value) => {
    setBasicInfo((prev) => {
      return prev?.map((d: any, i) =>
        i === gIndex
          ? { ...d, frequency: { ...d?.frequency, [type]: value } }
          : d
      );
    });
  };
  const CreateRuleAction = async (data) => {
    setSending(true);

    if (isAgencyBroadcast) {
      const broadcastPayload = {
        ...data,
        campaign_type: details.advertising_types,
        marketplace_id: "ALL",
      };
      const prevTokenType = localStorage.getItem("token_type");
      localStorage.setItem("token_type", "main_token");
      try {
        const response = await MakeApiCall("agency/broadcast/rule", "post", broadcastPayload, true);
        if (response?.status) {
          const summary = (response?.data as any)?.data ?? response?.data;
          const msg = `Broadcast complete - ${summary?.applied ?? 0} clients updated, ${summary?.failed ?? 0} failed, ${summary?.no_campaigns ?? 0} had no campaigns.`;
          DisplayNotification("success", "Broadcast Successful", msg);
          onSuccess();
          onHide();
        } else {
          setSending(false);
          DisplayNotification("error", "Error", response?.message);
        }
      } finally {
        localStorage.setItem("token_type", prevTokenType ?? "");
      }
      return;
    }

    const method = rule_details?.id ? "put" : "post";
    const path = rule_details?.id
      ? `rule-management/update-rule/${rule_details?.id}`
      : `rule-management/create-rule`;
    const first = await MakeApiCall(path, method, data, true);
    // One strategy per lever: a bid rule on campaigns an AI strategy already sets bids for is
    // refused (409). Ask which should control each campaign, then save once more.
    const pickedIds = [...new Set<string>((data?.sub_rules || []).flatMap((s) =>
      (s?.filtered_by?.campaign_list || []).map((c) => String(c?.campaign_id ?? ""))))].filter(Boolean);
    const response = await withOwnerChoice(owner.ask, first, `"${data?.name ?? "this rule"}"`, pickedIds,
      async (keepElsewhere, takeOver) => {
        const { subRules, emptied } = withoutPickedCampaigns(data?.sub_rules || [], keepElsewhere);
        if (emptied.length) {
          return {
            status: false,
            message: `Sub rule ${emptied.map((n) => `"${n}"`).join(", ")} would have no campaigns left. Pick other campaigns for it, or let this rule control their bids.`,
          } as typeof first;
        }
        return MakeApiCall(path, method, { ...data, sub_rules: subRules, take_over_campaign_ids: takeOver }, true);
      },
      { newKind: "rule" });
    if (!response) {
      // Cancelled, or every campaign stays where it is: nothing to save.
      setSending(false);
      return;
    }
    if (response?.status) {
      message.destroy();
      DisplayNotification("success", "Success", response?.message);
      onSuccess();
      onHide();
    } else {
      message.destroy();
      setSending(false);
      const errObj = (response as any)?.error;
      if (Object.keys(errObj || {})?.length > 0) {
        if (typeof Object.values(errObj)?.[0]?.[0] === "string") {
          message.error(`${Object.values(errObj)?.[0] || ""}`);
        } else {
          message.error(
            `Sub rule - ${
              Object?.values(Object.values(errObj)?.[0])?.[0]?.[0] || ""
            }`
          );
        }
      } else {
        DisplayNotification("error", "Error", response?.message);
      }
    }
  };

  const checkValidation = (details, basicInfo) => {
    const showError = (msg) => {
      DisplayNotification("error", "Error", msg);
      return false;
    };

    // Validate details object
    if (!details?.name) return showError("Please enter master rule name");
    if (!details?.rule_type) return showError("Please select rule type");
    if (!details?.rule_mode) return showError("Please enter rule mode");
    if (!details?.schedule_type) return showError("Please enter schedule type");

    if (details?.schedule_type === "custom_schedule") {
      if (!details?.schedule_day) return showError("Please enter schedule day");
      if (!details?.schedule_day_name)
        return showError("Please enter schedule day name");
      if (
        details?.schedule_day_name === "weeks" &&
        !details?.schedule_week_days
      ) {
        return showError("Please enter day list");
      }
    }

    // Validate basicInfo array
    if (basicInfo?.length > 0) {
      for (const bi of basicInfo) {
        if (!bi?.rule_name) return showError("Please enter sub rule name");
        if (!bi?.rule_type) return showError(`Please enter sub rule type`);

        if (!isAgencyBroadcast && !bi?.filtered_by?.campaign_list?.length)
          return showError(
            `Please select campaign of sub rule - ${bi?.rule_name}`
          );

        // Validate criteria inside basicInfo
        if (bi?.criteria?.length > 0) {
          for (const c of bi.criteria) {
            if (!c?.attribute)
              return showError(
                `Please select criteria metrics of sub rule - ${bi?.rule_name}`
              );
            if (!c?.measurement_type)
              return showError(
                `Please select measurement type of sub rule - ${bi?.rule_name}`
              );
            if (!c?.operator)
              return showError(
                `Please select criteria condition of sub rule - ${bi?.rule_name}`
              );
            if (!c?.value)
              return showError(
                `Please enter criteria value of sub rule - ${bi?.rule_name}`
              );
          }
        }

        // Search Term (keyword harvesting) rules have no bid action or time-period
        // window (fixed 30-day lookback). Validate their own fields instead.
        if (details?.rule_type === "search_term") {
          const negCriteria = bi?.negative_criteria || [];
          if (negCriteria.length > 0) {
            if (!bi?.move_to_negative_targeting_ids?.length)
              return showError(
                `Please select campaigns to add negatives to - ${bi?.rule_name}`
              );
            for (const c of negCriteria) {
              if (!c?.attribute || !c?.measurement_type || !c?.operator || !c?.value)
                return showError(
                  `Please complete the wasteful-term criteria - ${bi?.rule_name}`
                );
            }
          }
          continue; // skip bid/time-period checks below
        }

        if (!bi?.bid_change_type)
          return showError(
            `Please select action of sub rule - ${bi?.rule_name}`
          );
        if (
          bi?.bid_change_type !== "paused" &&
          bi?.bid_change_type !== "enabled" &&
          bi?.bid_change_type !== "do_nothing"
        ) {
          if (!bi?.bid_value)
            return showError(
              `Please enter action value of sub rule - ${bi?.rule_name}`
            );
          // if (!bi?.max_bid)
          //   return showError(
          //     `Please enter action max value of sub rule - ${bi?.rule_name}`
          //   );
        }

        // Validate time_periods
        const { type, start_date, end_date, days, delay_days } =
          bi?.time_periods || {};
        if (type === "date_range" && (!start_date || !end_date))
          return showError(
            `Please select date range of sub rule - ${bi?.rule_name}`
          );
        if (
          type === "lookback_period" &&
          (!days || delay_days === null || delay_days === undefined)
        )
          return showError(
            `Please select lookback period of sub rule - ${bi?.rule_name}`
          );
      }
    }

    // If everything is valid
    return true;
  };

  // const [metrics_filter, set_metrics_filter] = useState({
  //   attributes_dd_data: {
  //     acos: "ACOS",
  //     roas: "ROAS",
  //     spends: "Spends",
  //     sales: "Total Sales",
  //     cpc: "CPC",
  //     cvr: "Conversion Rate",
  //     unit_ordered: "Orders",
  //     clicks: "Clicks",
  //     impressions: "Impressions",
  //     ctr: "CTR",
  //     ad_sales_percentage: "Ad Sales Percentage",
  //     total_sales: "Total Sales",
  //     total_orders: "Total Orders",
  //     total_acos: "Total ACOS",
  //   },
  //   operators_dd_data: {
  //     ">=": ">=",
  //     "<=": "<=",
  //     ">": ">",
  //     "<": "<",
  //     "==": "=",
  //   },
  // });

  const GetAllTargetList = async (campaignIds) => {
    const cId = campaignIds?.map((d) => d?.campaign_id);
    const response = await MakeApiCall<any[]>(
      `day-parting/get-keyword-list`,
      `POST`,
      {
        type: 'ad_group',
        campaign_ids: cId,
        campaign_type: details?.advertising_type || 'SPONSORED_PRODUCTS',
        keyword_type: ['TARGETING_EXPRESSION', 'TARGETING_EXPRESSION_PREDEFINED'],
      },
      true
    );
    if (response?.status) {
      // Response may arrive as a bare array or wrapped (v3 formats: {data}/{records}).
      // Always store an array so downstream .filter()/.map() can't crash.
      const raw = response?.data as any;
      const list = Array.isArray(raw) ? raw : (raw?.data || raw?.records || []);
      setTargetList(list);
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };
  return (
    <>
    {owner.modal}
    {/* enforceFocus off: the "who sets the bids" question opens above this modal and needs focus. */}
    <Modal show={show} onHide={onHide} size="xl" centered backdrop="static" enforceFocus={false}>
      <Modal.Header closeButton>
        <Modal.Title>
          {isAgencyBroadcast
            ? (rule_details?.id ? "Edit & Re-broadcast to All Clients" : "Broadcast Rule to All Clients")
            : rule_details?.id ? "Edit Rule Book" : "Add Rule Book"}
        </Modal.Title>
      </Modal.Header>
      <Modal.Body>
        <div style={{ minHeight: "600px" }} id="add-rule-contaitner-id">
          <div className="row mb-5">
            <div className="col-12 col-md-4">
              <div className="position-relative mr-4">
                <label className="fw-bolder mb-1 text-primary">
                  Master Rule Name
                </label>
                <Input
                  placeholder="Enter Master Rule Name"
                  type="text"
                  size="large"
                  className="fs-7"
                  value={details?.name}
                  onChange={(e) => {
                    setDetails({
                      ...details,
                      name: e.target.value,
                    });
                  }}
                />
              </div>
            </div>
            {/* <div className="col-12 col-md-4">
              <div className="position-relative mr-4">
                <label className="fw-bolder mb-1 text-primary">Campaign</label>
                <Select
                  mode="multiple"
                  maxTagCount="responsive"
                  //   loading={allCampaignListLoading}
                  getPopupContainer={(triggerNode) => triggerNode.parentNode as HTMLElement}
                  filterOption={(input, option) =>
                    String(option?.label ?? "")
                      .toLowerCase()
                      .includes(input.toLowerCase())
                  }
                  style={{ width: "100%" }}
                  size="large"
                  allowClear
                  value={
                    details?.campaign_list &&
                    details?.campaign_list?.map((d) => d?.campaign_id)
                  }
                  onChange={(e, _) => {
                    const newArray = [];
                    _.forEach((item) => {
                      newArray.push({
                        campaign_type: item?.campaign_type,
                        campaign_name: item.label,
                        campaign_id: item.value,
                      });
                    });
                    console.log(newArray, "newArray");
                    setDetails({
                      ...details,
                      campaign_list: newArray,
                    });
                  }}
                  onBlur={() => {
                    GetAdGroupList(details?.campaign_list);
                  }}
                  placeholder="Select Campaigns"
                  options={campaign_list?.map((d) => {
                    return {
                      label: d?.campaign_name,
                      value: d?.campaign_id,
                      ...d,
                    };
                  })}
                />
              </div>
            </div> */}
            <div className="col-12 col-md-4">
              <div className="position-relative mr-4">
                <label className="fw-bolder mb-1 text-primary">
                  Ad Type <span className="text-danger">*</span>
                </label>
                {isAgencyBroadcast ? (
                  <Select
                    mode="multiple"
                    maxTagCount="responsive"
                    style={{ width: "100%" }}
                    placeholder="Select Ad Types"
                    size="large"
                    options={[
                      { label: "Sponsored Products", value: "SPONSORED_PRODUCTS" },
                      { label: "Sponsored Brands", value: "SPONSORED_BRANDS" },
                      { label: "Sponsored Display", value: "SPONSORED_DISPLAY" },
                    ]}
                    value={details.advertising_types}
                    onChange={(e) => {
                      const nonSp = e.some((t) => t !== "SPONSORED_PRODUCTS");
                      setDetails({
                        ...details,
                        advertising_types: e,
                        rule_type: nonSp ? "bid" : details.rule_type,
                      });
                    }}
                    getPopupContainer={(triggerNode) => triggerNode.parentNode as HTMLElement}
                  />
                ) : (
                  <Select
                    style={{ width: "100%" }}
                    placeholder="Select Ad Type"
                    size="large"
                    options={[
                      { label: "Sponsored Products", value: "SPONSORED_PRODUCTS" },
                      { label: "Sponsored Brands", value: "SPONSORED_BRANDS" },
                      { label: "Sponsored Display", value: "SPONSORED_DISPLAY" },
                    ]}
                    value={details?.advertising_type}
                    onChange={(e) => {
                      const isSpsd = e !== "SPONSORED_PRODUCTS";
                      setDetails({
                        ...details,
                        advertising_type: e,
                        rule_type: isSpsd ? "bid" : details?.rule_type,
                      });
                      if (isSpsd) {
                        const scope = e === "SPONSORED_BRANDS" ? "keywords" : "targets";
                        setBasicInfo((prev) =>
                          prev.map((s) => ({
                            ...s,
                            rule_type: scope,
                            bid_change_type: null,
                            bid_value: "",
                            filtered_by: {
                              ...(s.filtered_by || {}),
                              campaign_list: [],
                              portfolio_list: [],
                              adgroup_list: [],
                            },
                          }))
                        );
                      }
                      onAdTypeChange && onAdTypeChange(e);
                    }}
                    getPopupContainer={(triggerNode) => triggerNode.parentNode as HTMLElement}
                  />
                )}
              </div>
            </div>
            <div className="col-12 col-md-4">
              <div className="position-relative mr-4">
                <label className="fw-bolder mb-1 text-primary">
                  Rule Type <span className="text-danger">*</span>
                </label>
                <Select
                  style={{ width: "100%" }}
                  placeholder="Select Rule Type"
                  size="large"
                  disabled={hasNonSp}
                  options={
                    hasNonSp
                      ? [{ label: "Bid", value: "bid" }]
                      : [
                          { label: "Bid", value: "bid" },
                          { label: "Search Term (Beta)", value: "search_term" },
                          { label: "Budget", value: "budget" },
                        ]
                  }
                  value={details?.rule_type}
                  onChange={(e) => {
                    setDetails({ ...details, rule_type: e });
                    if (!rule_details?.id) {
                      setBasicInfo((prev) => prev.map((s) => setsBidsHere(s?.rule_type, e)
                        ? { ...s, filtered_by: { ...(s.filtered_by || {}), campaign_list: (s.filtered_by?.campaign_list || []).filter((c) => !aiOwners(c?.campaign_id).length) } }
                        : s));
                    }
                  }}
                  getPopupContainer={(triggerNode) => triggerNode.parentNode as HTMLElement}
                />
                {isAgencyBroadcast && (
                  <div className="alert alert-warning py-2 px-4 mt-2 mb-0 fs-8" style={{ borderRadius: 6 }}>
                    <i className="ki-outline ki-information-5 fs-5 me-2 text-warning" />
                    You can select <strong>multiple campaign types</strong> (Sponsored
                    Products, Brands, Display) at once in Ad Type above. Search Term and
                    Budget rule types are only available when Sponsored Products is the
                    only type selected.
                  </div>
                )}
              </div>
            </div>
            <div className="col-12 col-md-4">
              <div className="position-relative mr-4">
                <label className="fw-bolder mb-1 text-primary">Rule Mode</label>
                <Select
                  style={{ width: "100%" }}
                  placeholder="Select Rule Mode"
                  size="large"
                  options={[
                    { label: "Auto Run", value: "auto-run" },
                    { label: "Manual", value: "manual" },
                  ]}
                  value={details?.rule_mode}
                  onChange={(e) => {
                    setDetails({
                      ...details,
                      rule_mode: e,
                    });
                  }}
                  getPopupContainer={(triggerNode) => triggerNode.parentNode as HTMLElement}
                />
              </div>
            </div>
          </div>
          {/* <div className="row mb-5"></div> */}
          <div className="row mb-5">
            <div className="col-12">
              <div style={{ borderBottom: "1px solid #80808036" }}>
                <label className="fw-bolder mb-1 text-primary">Schedule</label>
              </div>
            </div>
          </div>
          <div className="row mb-5">
            <div className="col-4">
              <div className="position-relative mr-4">
                <label className="fw-bolder mb-1">Run this rulebook</label>
                <Select
                  style={{ width: "100%" }}
                  placeholder="Select Schedule Type"
                  size="large"
                  options={[
                    { label: "Daily", value: "daily" },
                    {
                      label: "On a custom schedule",
                      value: "custom_schedule",
                    },
                  ]}
                  value={details?.schedule_type}
                  onChange={(e) => {
                    setDetails({
                      ...details,
                      schedule_type: e,
                      schedule_day: null,
                      schedule_day_name: null,
                      schedule_week_days: null,
                    });
                  }}
                  getPopupContainer={(triggerNode) => triggerNode.parentNode as HTMLElement}
                />
                {scheduleSummary() && (
                  <div className="text-muted fs-8 mt-1">{scheduleSummary()}</div>
                )}
              </div>
            </div>
            {details?.schedule_type !== "daily" && (
              <>
                <div className="col-4">
                  <div className="position-relative mr-4">
                    <label className="fw-bolder mb-1">Every</label>
                    <div className="d-flex justify-content-between">
                      <Select
                        style={{ width: "45%" }}
                        placeholder="Select"
                        size="large"
                        options={[
                          { label: "1", value: "1" },
                          { label: "2", value: "2" },
                          { label: "3", value: "3" },
                          { label: "4", value: "4" },
                          { label: "5", value: "5" },
                          { label: "6", value: "6" },
                          { label: "7", value: "7" },
                          { label: "8", value: "8" },
                          { label: "9", value: "9" },
                          { label: "10", value: "10" },
                        ]}
                        value={details?.schedule_day}
                        onChange={(e) => {
                          setDetails({
                            ...details,
                            schedule_day: e,
                          });
                        }}
                        getPopupContainer={(triggerNode) =>
                          triggerNode.parentNode as HTMLElement
                        }
                      />
                      <Select
                        style={{ width: "45%" }}
                        placeholder="Select"
                        size="large"
                        options={[
                          { label: "Days", value: "days" },
                          { label: "Weeks", value: "weeks" },
                        ]}
                        value={details?.schedule_day_name}
                        onChange={(e) => {
                          setDetails({
                            ...details,
                            schedule_day_name: e,
                          });
                        }}
                        getPopupContainer={(triggerNode) =>
                          triggerNode.parentNode as HTMLElement
                        }
                      />
                    </div>
                  </div>
                </div>
                {details?.schedule_day_name === "weeks" && (
                  <div className="col-4">
                    <div className="position-relative mr-4">
                      <label className="fw-bolder mb-1">Day list</label>
                      <Select
                        style={{ width: "100%" }}
                        placeholder="Select Days"
                        mode="multiple"
                        maxTagCount="responsive"
                        size="large"
                        options={[
                          { label: "Sunday", value: "sunday" },
                          { label: "Monday", value: "monday" },
                          { label: "Tuesday", value: "tuesday" },
                          { label: "Wednesday", value: "wednesday" },
                          { label: "Thursday", value: "thursday" },
                          { label: "Friday", value: "friday" },
                          { label: "Saturday", value: "saturday" },
                        ]}
                        value={details?.schedule_week_days}
                        onChange={(e) => {
                          setDetails({
                            ...details,
                            schedule_week_days: e,
                          });
                        }}
                        getPopupContainer={(triggerNode) =>
                          triggerNode.parentNode as HTMLElement
                        }
                      />
                    </div>
                  </div>
                )}
              </>
            )}
          </div>
          <div className="separator separator-dashed mt-4" />
          <div className="row my-5">
            <div className="col-12">
              <Alert
                style={{ fontWeight: "bold" }}
                message={
                  isAgencyBroadcast
                    ? "This rule will be broadcast to all clients under your agency, across all their campaigns and marketplaces."
                    : "This rule will be applied only to campaigns that are currently enabled."
                }
                type={isAgencyBroadcast ? "info" : "warning"}
              />
            </div>
          </div>
          <div style={{ height: "500px", overflow: "auto" }}>
            {basicInfo?.map((d, i) => {
              return (
                <div
                  style={{
                    padding: "10px",
                    borderRadius: "7px",
                    border: "1px dashed #3f3f3f",
                    marginBottom: "10px",
                  }}
                >
                  <div className="row">
                    <div className="col-12 d-flex justify-content-end align-items-end">
                      {basicInfo?.length < 10 && (
                        <span
                          onClick={() => {
                            if (basicInfo?.length < 11) {
                              if (!isAgencyBroadcast && d?.filtered_by?.campaign_list?.length === 0) {
                                message.destroy();
                                DisplayNotification(
                                  "error",
                                  "Error",
                                  "Please select campaign"
                                );
                              } else {
                                const campaignData = {
                                  campaign_list: prefillCampaigns(defaultData.rule_type),
                                };
                                const updatedData = {
                                  ...defaultData,
                                  filtered_by: {
                                    ...defaultData?.filtered_by,
                                    ...campaignData,
                                  },
                                };
                                let basicInfo_ = basicInfo;
                                basicInfo_?.push(updatedData);
                                setBasicInfo([...basicInfo_]);
                              }
                            }
                          }}
                          className="btn btn-info btn-sm btn-icon me-3"
                        >
                          <i className="fa fa-plus" />
                        </span>
                      )}
                      {basicInfo?.length > 1 && (
                        <span
                          className="btn btn-danger btn-sm btn-icon"
                          onClick={() => {
                            if (d?.id) {
                              set_delete_sub_rules([
                                ...delete_sub_rules,
                                d?.id,
                              ]);
                              setBasicInfo(
                                basicInfo?.filter((d, o) => o !== i)
                              );
                            } else {
                              setBasicInfo(
                                basicInfo?.filter((d, o) => o !== i)
                              );
                            }
                          }}
                        >
                          <i className="fa fa-minus" />
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="row">
                    <div className="col-4">
                      <div className="position-relative">
                        <label className="fw-bolder mb-1 text-primary">
                          Sub Rule Name&nbsp;{i + 1}
                        </label>

                        <Input
                          placeholder="Enter text"
                          size="large"
                          style={{ width: "100%" }}
                          value={d?.rule_name || null}
                          onChange={(e) => {
                            updateRuleNameByIndex(i, e.target.value);
                          }}
                        />
                      </div>
                    </div>

                    <div className="col-4">
                      <div className="position-relative">
                        <label className="fw-bolder mb-1 text-primary">
                          Rule Type
                        </label>
                        <Select
                          style={{ width: "100%" }}
                          placeholder="Select Targeting Type"
                          size="large"
                          options={
                            isAgencyBroadcast
                              ? [
                                  { label: "Keywords", value: "keywords" },
                                  { label: "Targets", value: "targets" },
                                  { label: "Campaigns", value: "campaigns" },
                                  { label: "Portfolios", value: "portfolios" },
                                ]
                              : details?.advertising_type === "SPONSORED_BRANDS"
                              ? [{ label: "Keywords", value: "keywords" }]
                              : details?.advertising_type === "SPONSORED_DISPLAY"
                              ? [{ label: "Targets", value: "targets" }]
                              : [
                                  { label: "Campaigns", value: "campaigns" },
                                  { label: "Portfolios", value: "portfolios" },
                                  { label: "Keywords", value: "keywords" },
                                  { label: "Targets", value: "targets" },
                                ]
                          }
                          value={d?.rule_type}
                          onChange={(e) => {
                            updateRuleTypeByIndex(i, e);
                            const updatedBasicInfo = [...basicInfo];

                            const campaignData = {
                              campaign_list: prefillCampaigns(e),
                            };
                            updatedBasicInfo[i].filtered_by = {
                              ...campaignData,
                            };

                            // Each scope offers a different action list, so an action
                            // carried over from the previous scope can be one this one
                            // does not support — a portfolio budget action left on a
                            // keyword scope, for instance, which the engine has no
                            // executor for and silently drops.
                            updatedBasicInfo[i].bid_change_type = null;
                            updatedBasicInfo[i].bid_value = "";
                            updatedBasicInfo[i].max_bid = "";

                            // Restore the default window if a previous scope left it
                            // cleared, so the period picker always has something to show.
                            if (!updatedBasicInfo[i].time_periods?.type) {
                              updatedBasicInfo[i].time_periods = {
                                ...defaultData.time_periods,
                              };
                            }

                            // Update the state with the new array
                            setBasicInfo(updatedBasicInfo);
                            // if (
                            //   e === "ad_groups" &&
                            //   d?.filtered_by?.campaign_list?.length > 0
                            // ) {
                            //   const newadGorouplist = adGroupList.filter(
                            //     (adGroup) =>
                            //       campaign_list.some(
                            //         (campaign) =>
                            //           campaign.campaign_id ===
                            //           adGroup.campaign_id
                            //       )
                            //   );
                            //   const ad_groupData = {
                            //     adgroup_list: newadGorouplist,
                            //   };

                            //   updateFilterByIndex(i, ad_groupData);
                            // } else {
                            //   updateFilterByIndex(i, []);
                            // }
                          }}
                          getPopupContainer={(triggerNode) =>
                            triggerNode.parentNode as HTMLElement
                          }
                        />
                        {isAgencyBroadcast && (
                          <div className="alert alert-warning py-2 px-4 mt-2 mb-0 fs-8" style={{ borderRadius: 6 }}>
                            <i className="ki-outline ki-information-5 fs-5 me-2 text-warning" />
                            This sub-rule's scope decides which selected campaign types it
                            runs on, <strong>Keywords</strong> also applies to Sponsored
                            Brands, <strong>Targets</strong> also applies to Sponsored
                            Display, and <strong>Campaigns/Portfolios/Products</strong> apply
                            to Sponsored Products only. It's automatically skipped for any
                            selected type it doesn't match.
                          </div>
                        )}
                      </div>
                    </div>
                    {!isAgencyBroadcast && (
                    <div className="col-4 d-flex align-items-end">
                      <button
                        className="btn btn-primary btn-sm"
                        disabled={!d?.rule_type}
                        onClick={() => {
                          setIsOpenRuleFilter(!isOpenRuleFilter);
                        }}
                      >
                        Filters <i className="ki-outline ki-filter fs-2 ms-1"></i>
                      </button>
                    </div>
                    )}
                    {/* {d?.rule_type === "ad_groups" && (
                      <div className="col-4">
                        <div className="position-relative">
                          <label className="fw-bolder mb-1 text-primary">
                            Select adgroup
                          </label>
                          <Select
                            style={{ width: "100%" }}
                            placeholder="Select Targeting Type"
                            size="large"
                            mode="multiple"
                            maxTagCount={"responsive"}
                            options={adGroupList?.map((al) => {
                              console.log(al, "al");
                              return {
                                ...al,
                                label: al?.name,
                                value: al?.ad_group_id,
                              };
                            })}
                            value={d?.filtered_by?.ad_groups?.map(
                              (fb) => fb?.adgroup_id
                            )}
                            onChange={(e, _) => {
                              const data = _?.map((list) => {
                                return {
                                  adgroup_id: list?.ad_group_id,
                                  adgroup_name: list?.name,
                                  campaign_id: list?.campaign_id,
                                  campaign_name: list?.campaign_name,
                                };
                              });
                              const myData = { ad_groups: data };
                              updateFilterByIndex(i, myData);
                            }}
                            getPopupContainer={(triggerNode) =>
                              triggerNode.parentNode as HTMLElement
                            }
                          />
                        </div>
                      </div>
                    )} */}
                  </div>

                  <div className="separator separator-dashed my-4" />
                  {/* ----------------------------------------------------------------------------------------------------------------------------------------------- Filter by  */}
                  {!isAgencyBroadcast && isOpenRuleFilter && (
                    <div className="row border border-gray-300 border-dashed rounded px-0 mx-0 py-5 authFadeInBottomRuleFilter">
                      <div className="col-12 mb-5">
                        <label className="fs-4 fw-semibold">Filter</label>
                      </div>
                      <div className="col-12 mb-5">
                        <label className="fw-bolder mb-1 text-gray-700">
                          Campaign List
                        </label>
                        {setsBidsHere(d?.rule_type) && aiOwnedCount > 0 && (
                          <div className="text-muted fs-8 mb-1">
                            {aiOwnedCount} campaign{aiOwnedCount === 1 ? " is" : "s are"} run by an AI strategy and {aiOwnedCount === 1 ? "is" : "are"} not picked for you.
                            You can add one (not Autopilot's); saving asks whether the AI strategy or this rule should control its bids.
                          </div>
                        )}
                        <Select
                          mode="multiple"
                          maxTagCount="responsive"
                          //   loading={allCampaignListLoading}
                          getPopupContainer={() =>
                            document.getElementById("add-rule-contaitner-id")
                          }
                          filterOption={(input, option) =>
                            (option?.campaign_name ?? "")
                              .toLowerCase()
                              .includes(input.toLowerCase())
                          }
                          style={{ width: "100%" }}
                          size="large"
                          allowClear
                          onChange={(e, _) => {
                            const selectedCamp = _?.map((d) => {
                              return {
                                campaign_id: d?.campaign_id,
                                campaign_name: d?.campaign_name,
                                campaign_type: d?.campaign_type,
                                state: d?.state,
                              };
                            });
                            const myData = {
                              campaign_list: selectedCamp,
                              adgroup_list: [],
                            };
                            updateFilterByIndex(i, myData);
                          }}
                          placeholder="Select Campaigns"
                          options={campaign_list?.map((c) => {
                            const taken = setsBidsHere(d?.rule_type) ? aiOwners(c?.campaign_id) : [];
                            return {
                              label: (
                                <span>
                                  {c?.campaign_name} -{" "}
                                  <Tag
                                    color={
                                      c?.state === "ENABLED"
                                        ? "green"
                                        : c?.state === "PAUSED"
                                        ? "orange"
                                        : "red"
                                    }
                                  >
                                    {c?.state}
                                  </Tag>
                                  {taken.map((o) => (
                                    <Tag key={o.id} color={o.autopilot ? "purple" : "orange"}>{ownerTag(o)}</Tag>
                                  ))}
                                </span>
                              ),
                              value: c?.campaign_id,
                              // Autopilot's campaigns cannot get a bid rule: its next plan would take them back.
                              // One already in the rule (an older save) stays removable.
                              disabled: taken.length > 0 && taken.some((o) => o.autopilot) && !pickedIds[i]?.has(String(c?.campaign_id)),
                              ...c,
                            };
                          })}
                          value={d?.filtered_by?.campaign_list?.map(
                            (fb) => fb?.campaign_id
                          )}
                        />
                      </div>
                      <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                        <label className="fw-bolder mb-1 text-gray-700">
                          Portfolio List
                        </label>
                        <Select
                          mode="multiple"
                          maxTagCount="responsive"
                          //   loading={allCampaignListLoading}
                          getPopupContainer={() =>
                            document.getElementById("add-rule-contaitner-id")
                          }
                          filterOption={(input, option) =>
                            String(option?.label ?? "")
                              .toLowerCase()
                              .includes(input.toLowerCase())
                          }
                          style={{ width: "100%" }}
                          size="large"
                          allowClear
                          onChange={(e, _) => {
                            const myData = { portfolio_list: e };
                            updateFilterByIndex(i, myData);
                          }}
                          placeholder="Select Portfolio"
                          options={portfolioList?.map((d) => {
                            return {
                              label: d?.name,
                              value: d?.portfolioId,
                            };
                          })}
                          value={d?.filtered_by?.portfolio_list}
                        />
                      </div>{" "}
                      {d?.rule_type !== "portfolios" && (
                        <>
                          <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                            <label className="fw-bolder mb-1 text-gray-700">
                              Campaign State
                            </label>
                            <Select
                              getPopupContainer={() =>
                                document.getElementById(
                                  "add-rule-contaitner-id"
                                )
                              }
                              filterOption={(input, option) =>
                                String(option?.label ?? "")
                                  .toLowerCase()
                                  .includes(input.toLowerCase())
                              }
                              style={{ width: "100%" }}
                              size="large"
                              allowClear
                              onChange={(e, _) => {
                                const myData = { campaign_state: e };
                                updateFilterByIndex(i, myData);
                              }}
                              placeholder="Select Campaign State"
                              options={[
                                {
                                  label: "Enabled",
                                  value: "ENABLED",
                                },
                                {
                                  label: "Paused",
                                  value: "PAUSED",
                                },
                                {
                                  label: "Archived",
                                  value: "ARCHIVED",
                                },
                              ]}
                              value={d?.filtered_by?.campaign_state}
                            />
                          </div>{" "}
                          <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                            <label className="fw-bolder mb-1 text-gray-700">
                              Campaign Targeting Type
                            </label>
                            <Select
                              getPopupContainer={() =>
                                document.getElementById(
                                  "add-rule-contaitner-id"
                                )
                              }
                              filterOption={(input, option) =>
                                String(option?.label ?? "")
                                  .toLowerCase()
                                  .includes(input.toLowerCase())
                              }
                              style={{ width: "100%" }}
                              size="large"
                              allowClear
                              onChange={(e, _) => {
                                const myData = { campaign_targeting_type: e };
                                updateFilterByIndex(i, myData);
                              }}
                              placeholder="Select Campaign Targeting Type"
                              options={[
                                {
                                  label: "Auto",
                                  value: "AUTO",
                                },
                                {
                                  label: "Manual",
                                  value: "MANUAL",
                                },
                              ]}
                              value={d?.filtered_by?.campaign_targeting_type}
                            />
                          </div>
                          {/* "Campaign Type" (SP/SB/SD) filter removed: Rule Book operates on
                              Sponsored Products only (campaign picker fetches SPONSORED_PRODUCTS),
                              so an ad-type filter was misleading. */}
                        </>
                      )}
                      {d?.rule_type === "campaigns" && (
                        <>
                          <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                            <label className="fw-bolder mb-1 text-gray-700">
                              Campaign Budget
                            </label>
                            <Input
                              style={{ width: "100%" }}
                              size="large"
                              prefix={currencySign}
                              onChange={(e) => {
                                const myData = {
                                  campaign_budget: e.target.value,
                                };
                                updateFilterByIndex(i, myData);
                              }}
                              placeholder="Enter Campaign Budget"
                              value={d?.filtered_by?.campaign_budget}
                            />
                          </div>
                        </>
                      )}
                      {d?.rule_type === "campaigns" ||
                      d?.rule_type === "keywords" ||
                      d?.rule_type === "targets" ? (
                        <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                          <label className="fw-bolder mb-1 text-gray-700">
                            Campaign Start Date
                          </label>
                          <DatePicker
                            style={{ width: "100%" }}
                            size="large"
                            // open
                            format={DateFormat}
                            getPopupContainer={() =>
                              document.getElementById("add-rule-contaitner-id")
                            }
                            onChange={(e, _) => {
                              if (!e) {
                                // user cleared the date
                                updateFilterByIndex(i, {
                                  campaign_start_date: null,
                                });
                              } else {
                                const myData = {
                                  campaign_start_date: e.format("YYYY-MM-DD"),
                                };
                                updateFilterByIndex(i, myData);
                              }
                            }}
                            placeholder="Select Campaign Start Date"
                            value={
                              d?.filtered_by?.campaign_start_date
                                ? dayjs(d?.filtered_by?.campaign_start_date)
                                : null
                            }
                          />
                        </div>
                      ) : (
                        ""
                      )}
                      {d?.rule_type === "keywords" ||
                      d?.rule_type === "ad_groups" ||
                      d?.rule_type === "targets" ? (
                        <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                          <label className="fw-bolder mb-1 text-gray-700">
                            Ad Group State
                          </label>
                          <Select
                            getPopupContainer={() =>
                              document.getElementById("add-rule-contaitner-id")
                            }
                            filterOption={(input, option) =>
                              String(option?.label ?? "")
                                .toLowerCase()
                                .includes(input.toLowerCase())
                            }
                            style={{ width: "100%" }}
                            size="large"
                            allowClear
                            onChange={(e, _) => {
                              const myData = { ad_group_state: e };
                              updateFilterByIndex(i, myData);
                            }}
                            placeholder="Select Ad Group State"
                            options={[
                              {
                                label: "Enabled",
                                value: "ENABLED",
                              },
                              {
                                label: "Paused",
                                value: "PAUSED",
                              },
                            ]}
                            value={d?.filtered_by?.ad_group_state}
                          />
                        </div>
                      ) : (
                        ""
                      )}
                      {d?.rule_type === "keywords" && (
                        <>
                          <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                            <label className="fw-bolder mb-1 text-gray-700">
                              Keywords
                            </label>
                            <Select
                              mode="multiple"
                              maxTagCount={"responsive"}
                              getPopupContainer={() =>
                                document.getElementById(
                                  "add-rule-contaitner-id"
                                )
                              }
                              filterOption={(input, option) =>
                                String(option?.label ?? "")
                                  .toLowerCase()
                                  .includes(input.toLowerCase())
                              }
                              style={{ width: "100%" }}
                              size="large"
                              allowClear
                              onChange={(e, _) => {
                                const selectedKeyword = _?.map((d) => {
                                  return {
                                    keyword_id: d?.keyword_id,
                                    keyword: d?.keyword,
                                    ...d,
                                  };
                                });
                                const myData = {
                                  keyword_list: selectedKeyword,
                                };
                                updateFilterByIndex(i, myData);
                              }}
                              placeholder="Select Keywords"
                              options={(Array.isArray(keywordList) ? keywordList : [])
                                .filter((keyword) =>
                                  (d?.filtered_by?.campaign_list || []).some(
                                    (campaign) =>
                                      campaign.campaign_id ===
                                      keyword.campaign_id
                                  )
                                )
                                ?.map((d) => {
                                  return {
                                    label: d?.keyword,
                                    value: d?.keyword_id,
                                    ...d,
                                  };
                                })}
                              value={d?.filtered_by?.keyword_list?.map(
                                (fb) => fb?.keyword_id
                              )}
                            />
                          </div>
                          <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                            <label className="fw-bolder mb-1 text-gray-700">
                              Keyword Match Type
                            </label>
                            <Select
                              getPopupContainer={() =>
                                document.getElementById(
                                  "add-rule-contaitner-id"
                                )
                              }
                              filterOption={(input, option) =>
                                String(option?.label ?? "")
                                  .toLowerCase()
                                  .includes(input.toLowerCase())
                              }
                              style={{ width: "100%" }}
                              size="large"
                              allowClear
                              onChange={(e, _) => {
                                const myData = { keyword_match_type: e };
                                updateFilterByIndex(i, myData);
                              }}
                              placeholder="Select Keyword Match Type"
                              options={[
                                {
                                  label: "Broad",
                                  value: "BROAD",
                                },
                                {
                                  label: "Exact",
                                  value: "EXACT",
                                },
                                {
                                  label: "Paused",
                                  value: "PHRASE",
                                },
                              ]}
                              value={d?.filtered_by?.keyword_match_type}
                            />
                          </div>
                          <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                            <label className="fw-bolder mb-1 text-gray-700">
                              Keyword State
                            </label>
                            <Select
                              getPopupContainer={() =>
                                document.getElementById(
                                  "add-rule-contaitner-id"
                                )
                              }
                              filterOption={(input, option) =>
                                String(option?.label ?? "")
                                  .toLowerCase()
                                  .includes(input.toLowerCase())
                              }
                              style={{ width: "100%" }}
                              size="large"
                              allowClear
                              onChange={(e, _) => {
                                const myData = { keyword_state: e };
                                updateFilterByIndex(i, myData);
                              }}
                              placeholder="Select Keyword State"
                              options={[
                                {
                                  label: "Enabled",
                                  value: "ENABLED",
                                },
                                {
                                  label: "Paused",
                                  value: "PAUSED",
                                },
                              ]}
                              value={d?.filtered_by?.keyword_state}
                            />
                          </div>
                        </>
                      )}
                      {d?.rule_type === "ad_groups" && (
                        <>
                          <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                            <label className="fw-bolder mb-1 text-gray-700">
                              Ad Groups
                            </label>
                            <Select
                              mode="multiple"
                              maxTagCount={"responsive"}
                              getPopupContainer={() =>
                                document.getElementById(
                                  "add-rule-contaitner-id"
                                )
                              }
                              filterOption={(input, option) =>
                                String(option?.label ?? "")
                                  .toLowerCase()
                                  .includes(input.toLowerCase())
                              }
                              style={{ width: "100%" }}
                              size="large"
                              allowClear
                              onChange={(e, _) => {
                                const selectedAdGroup = _?.map((d) => {
                                  return {
                                    ad_group_id: d?.ad_group_id,
                                    ad_group_name: d?.name,
                                    ...d,
                                  };
                                });
                                const myData = {
                                  adgroup_list: selectedAdGroup,
                                };
                                updateFilterByIndex(i, myData);
                              }}
                              placeholder="Select Ad Groups"
                              options={(Array.isArray(adGroupList) ? adGroupList : [])
                                .filter((adGroup) =>
                                  (d?.filtered_by?.campaign_list || []).some(
                                    (campaign) =>
                                      campaign.campaign_id ===
                                      adGroup.campaign_id
                                  )
                                )
                                ?.map((d) => {
                                  return {
                                    label: d?.name,
                                    value: d?.ad_group_id,
                                    ...d,
                                  };
                                })}
                              value={d?.filtered_by?.adgroup_list?.map(
                                (fb) => fb?.ad_group_id
                              )}
                            />
                          </div>
                        </>
                      )}
                      {d?.rule_type === "targets" && (
                        <>
                          <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                            <label className="fw-bolder mb-1 text-gray-700">
                              Targets List
                            </label>
                            <Select
                              mode="multiple"
                              maxTagCount={"responsive"}
                              getPopupContainer={() =>
                                document.getElementById(
                                  "add-rule-contaitner-id"
                                )
                              }
                              filterOption={(input, option) =>
                                String(option?.label ?? "")
                                  .toLowerCase()
                                  .includes(input.toLowerCase())
                              }
                              style={{ width: "100%" }}
                              size="large"
                              allowClear
                              onChange={(e, _) => {
                                const selectedKeyword = _?.map((d) => {
                                  return {
                                    keyword_id: d?.keyword_id,
                                    keyword: d?.keyword,
                                    ...d,
                                  };
                                });
                                const myData = {
                                  targets_list: selectedKeyword,
                                };
                                updateFilterByIndex(i, myData);
                              }}
                              placeholder="Select Keywords"
                              options={(Array.isArray(targetList) ? targetList : [])
                                .filter((keyword) =>
                                  (d?.filtered_by?.campaign_list || []).some(
                                    (campaign) =>
                                      campaign.campaign_id ===
                                      keyword.campaign_id
                                  )
                                )
                                ?.map((d) => {
                                  return {
                                    label: d?.keyword,
                                    value: d?.keyword_id,
                                    ...d,
                                  };
                                })}
                              value={d?.filtered_by?.targets_list?.map(
                                (fb) => fb?.keyword_id
                              )}
                            />
                          </div>
                          <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5">
                            <label className="fw-bolder mb-1 text-gray-700">
                              Target State
                            </label>
                            <Select
                              getPopupContainer={() =>
                                document.getElementById(
                                  "add-rule-contaitner-id"
                                )
                              }
                              filterOption={(input, option) =>
                                String(option?.label ?? "")
                                  .toLowerCase()
                                  .includes(input.toLowerCase())
                              }
                              style={{ width: "100%" }}
                              size="large"
                              allowClear
                              onChange={(e, _) => {
                                const myData = { target_states: e };
                                updateFilterByIndex(i, myData);
                              }}
                              placeholder="Select Target State"
                              options={[
                                {
                                  label: "Enabled",
                                  value: "ENABLED",
                                },
                                {
                                  label: "Paused",
                                  value: "PAUSED",
                                },
                              ]}
                              value={d?.filtered_by?.target_states}
                            />
                          </div>
                        </>
                      )}
                      {/* <div className="col-12 col-md-6 col-lg-4 col-xl-3 mb-5 d-flex align-items-end">
                        <Popover
                          placement="bottom"
                          trigger="click"
                          getPopupContainer={(triggerNode) =>
                            triggerNode.parentNode as HTMLElement
                          }
                          open={isOpenMetricsPopover === i}
                          content={
                            <div className="">
                              {d?.filtered_by?.metrics_filter_obj?.map(
                                (mo, index) => {
                                  return (
                                    <div className="mt-3 d-flex">
                                      <Select
                                        placeholder="Select Metric"
                                        allowClear
                                        options={Object.entries(
                                          metrics_filter?.attributes_dd_data
                                        )?.map((d) => {
                                          return {
                                            label: d[1],
                                            value: d[0],
                                          };
                                        })}
                                        value={mo?.attribute}
                                        onChange={(e) => {
                                          const myData = {
                                            metrics_filter_obj:
                                              d?.filtered_by?.metrics_filter_obj?.map(
                                                (d, mindex) => {
                                                  if (mindex === index) {
                                                    return {
                                                      ...d,
                                                      attribute: e,
                                                    };
                                                  }
                                                  return d;
                                                }
                                              ),
                                          };
                                          updateFilterByIndex(i, myData);
                                        }}
                                        style={{ width: "200px" }}
                                      />
                                      <Select
                                        className="ms-1"
                                        allowClear
                                        options={Object.entries(
                                          metrics_filter?.operators_dd_data
                                        )?.map((d) => {
                                          return {
                                            label: d[1],
                                            value: d[0],
                                          };
                                        })}
                                        value={mo?.operator}
                                        onChange={(e) => {
                                          const myData = {
                                            metrics_filter_obj:
                                              d?.filtered_by?.metrics_filter_obj?.map(
                                                (d, mindex) => {
                                                  if (mindex === index) {
                                                    return {
                                                      ...d,
                                                      operator: e,
                                                    };
                                                  }
                                                  return d;
                                                }
                                              ),
                                          };
                                          updateFilterByIndex(i, myData);
                                        }}
                                        style={{ width: "100px" }}
                                        placeholder="Select Condition"
                                      />
                                      <Input
                                        style={{ width: "120px" }}
                                        className="ms-1"
                                        value={mo?.value}
                                        onChange={(e) => {
                                          const myData = {
                                            metrics_filter_obj:
                                              d?.filtered_by?.metrics_filter_obj?.map(
                                                (d, mindex) => {
                                                  if (mindex === index) {
                                                    return {
                                                      ...d,
                                                      value: e.target.value,
                                                    };
                                                  }
                                                  return d;
                                                }
                                              ),
                                          };
                                          updateFilterByIndex(i, myData);
                                        }}
                                        placeholder="Enter Value"
                                      />

                                      <span
                                        className="btn btn-icon btn-light-primary btn-outline w-30px h-30px position-relative border-0 cursor-pointer ms-1"
                                        onClick={() => {
                                          const deletedData =
                                            d?.filtered_by?.metrics_filter_obj?.filter(
                                              (d, i) => i !== index
                                            );
                                          const myData = {
                                            metrics_filter_obj: deletedData,
                                          };
                                          updateFilterByIndex(i, myData);
                                        }}
                                      >
                                        <i className="ki-outline ki-cross fs-2" />
                                      </span>
                                    </div>
                                  );
                                }
                              )}
                              <div className="text-center">
                                <button
                                  className="btn btn-light-primary btn-sm mt-5"
                                  onClick={() => {
                                    const newData = [
                                      ...(d?.filtered_by?.metrics_filter_obj ||
                                        []),
                                      {
                                        attribute: null,
                                        operator: null,
                                        value: "",
                                      },
                                    ];
                                    console.log(newData, "metrics_filter");
                                    const myData = {
                                      metrics_filter_obj: newData,
                                    };
                                    updateFilterByIndex(i, myData);
                                  }}
                                >
                                  <i className="ki-outline ki-plus fs-2" />
                                  Add
                                </button>
                              </div>

                              <div className="separator separator-dashed my-2"></div>
                              <div className="d-flex justify-content-between">
                                <button
                                  className="btn btn-light-danger btn-sm"
                                  onClick={() => {
                                    const updatedBasicInfo = [...basicInfo];

                                    if (i >= 0 && i < updatedBasicInfo.length) {
                                      delete updatedBasicInfo[i].filtered_by
                                        ?.metrics_filter_obj;
                                    }

                                    setBasicInfo(updatedBasicInfo);
                                    setIsOpenMetricsPopover("");
                                  }}
                                >
                                  Clear all
                                </button>
                                <button
                                  disabled={
                                    d?.filtered_by?.metrics_filter_obj?.filter(
                                      (item) =>
                                        !item.attribute ||
                                        !item.operator ||
                                        !item.value
                                    )?.length > 0
                                  }
                                  className="btn btn-primary btn-sm"
                                  onClick={() => {
                                    setIsOpenMetricsPopover("");
                                  }}
                                >
                                  Apply
                                </button>
                              </div>
                            </div>
                          }
                        >
                          <button
                            className="btn btn-primary btn-sm"
                            onClick={() => {
                              setIsOpenMetricsPopover(i);
                            }}
                          >
                            <i className="ki-outline ki-plus fs-2" />
                            Metrics{" "}
                          </button>
                        </Popover>
                      </div> */}
                    </div>
                  )}
                  {/* ----------------------------------------------------------------------------------------------------------------------------------------------- Filter by  */}
                  <div className="separator separator-dashed my-4" />
                  <div>
                    <Collapse
                      activeKey={[CollapseKey]}
                      accordion={true}
                      onChange={(key) => {
                        setCollapseKeyChange(
                          Array.isArray(key) ? key[0] ?? "" : key
                        );
                      }}
                      className="border border-gray-300 bg-gray-100 border-dashed rounded mb-2 commonCollapseDiv"
                    >
                      <Panel
                        header={
                          <>
                            <h3 className="fs-4 fw-semibold mb-0 ms-4">
                              Criteria
                            </h3>
                          </>
                        }
                        key={`criteria_${i}`}
                      >
                        <>
                          <div className="mt-3">
                            {d?.criteria?.map((s, j) => (
                              <div className="row g-9 mb-3 align-items-center ">
                                <div className="col-md-1 text-center">
                                  <label className=" fs-5 fw-bold mb-0 d-flex">
                                    {j !== 0 && <div>And</div>}&nbsp;
                                    <div>If</div>
                                  </label>
                                </div>
                                <div className="col-md-3">
                                  <Select
                                    placeholder="Attribute"
                                    allowClear
                                    getPopupContainer={(triggerNode) =>
                                      triggerNode.parentNode as HTMLElement
                                    }
                                    value={s?.attribute}
                                    options={attributeOptionsFor(
                                      d?.rule_type
                                    )?.map((a) => ({
                                      label: a?.label,
                                      value: a?.key,
                                    }))}
                                    onChange={(e) => updateAttribute(i, j, e)}
                                    style={{ width: "100%" }}
                                  />
                                </div>
                                <div className="col-md-2 px-0">
                                  <Select
                                    allowClear
                                    placeholder="Measurement Type"
                                    getPopupContainer={(triggerNode) =>
                                      triggerNode.parentNode as HTMLElement
                                    }
                                    value={s?.measurement_type}
                                    options={[
                                      { label: "In total", value: "in_total" },
                                      {
                                        label: "On average per day",
                                        value: "aveg",
                                      },
                                    ]}
                                    onChange={(e) =>
                                      updateMeasurementType(i, j, e)
                                    }
                                    style={{ width: "100%" }}
                                  />
                                </div>
                                <div className="col-md-2">
                                  <Select
                                    placeholder="Operator"
                                    getPopupContainer={(triggerNode) =>
                                      triggerNode.parentNode as HTMLElement
                                    }
                                    allowClear
                                    value={s?.operator}
                                    onChange={(e) => updateOperator(i, j, e)}
                                    options={(
                                      dropdownList?.operators || []
                                    )?.map((op) => ({
                                      label: op,
                                      value: op,
                                    }))}
                                    style={{ width: "100%" }}
                                  />
                                </div>
                                <div className="col-md-2 ps-0">
                                  <Input
                                    placeholder="Value"
                                    value={s?.value}
                                    onChange={(e) => {
                                      const inputValue = e.target.value;

                                      const isNonNegativeNumber =
                                        /^(\d*\.?\d+|\d+\.?\d*)$/.test(
                                          inputValue
                                        );

                                      if (
                                        isNonNegativeNumber ||
                                        inputValue === ""
                                      ) {
                                        updateValue(i, j, inputValue);
                                      }
                                    }}
                                  />
                                </div>
                                <div className="col-md-2 px-0 ">
                                  <div className="d-flex">
                                    {d?.criteria?.length < 5 && (
                                      <span
                                        onClick={() => {
                                          addCriteria(i);
                                        }}
                                        className="btn btn-light-info btn-sm btn-icon me-3"
                                      >
                                        <i className="fa fa-plus" />
                                      </span>
                                    )}
                                    {d?.criteria?.length > 1 && (
                                      <span
                                        className="btn btn-light-danger btn-sm btn-icon"
                                        onClick={() => {
                                          removeCriteria(i, j);
                                        }}
                                      >
                                        <i className="fa fa-minus" />
                                      </span>
                                    )}
                                  </div>
                                </div>
                              </div>
                            ))}
                          </div>
                        </>
                      </Panel>
                    </Collapse>
                    {details?.rule_type === "search_term" && (
                      <Collapse
                        activeKey={[CollapseKey]}
                        accordion={true}
                        onChange={(key) => {
                          setCollapseKeyChange(
                            Array.isArray(key) ? key[0] ?? "" : key
                          );
                        }}
                        className="border border-gray-300 bg-gray-100 border-dashed rounded mb-2 commonCollapseDiv"
                      >
                        <Panel
                          header={
                            <h3 className="fs-4 fw-semibold mb-0 ms-4">
                              Keyword Harvesting
                            </h3>
                          }
                          key={`harvest_${i}`}
                        >
                          {/* Match type for harvested keywords → filtered_by.keyword_match_type */}
                          <div className="row g-5 mb-5">
                            <div className="col-12 col-md-4">
                              <label className="fw-bolder mb-1 text-gray-700">
                                Harvested keyword match type
                              </label>
                              <Select
                                mode="multiple"
                                style={{ width: "100%" }}
                                size="large"
                                placeholder="Match type(s)"
                                getPopupContainer={() =>
                                  document.getElementById("add-rule-contaitner-id")
                                }
                                value={
                                  d?.filtered_by?.keyword_match_type?.length
                                    ? d.filtered_by.keyword_match_type
                                    : ["EXACT"]
                                }
                                onChange={(e) =>
                                  updateFilterByIndex(i, { keyword_match_type: e })
                                }
                                options={[
                                  { label: "Exact", value: "EXACT" },
                                  { label: "Phrase", value: "PHRASE" },
                                  { label: "Broad", value: "BROAD" },
                                ]}
                              />
                              <div className="text-muted fs-8 mt-1">
                                Winning search terms are created as new enabled keywords
                                for each selected match type (bid = the term's average CPC).
                              </div>
                            </div>
                          </div>

                          {/* Optional: block wasteful terms as negative keywords */}
                          <div className="row g-5 mb-3">
                            <div className="col-12 col-md-4">
                              <label className="fw-bolder mb-1 text-gray-700">
                                Add negative keywords?
                              </label>
                              <Select
                                style={{ width: "100%" }}
                                size="large"
                                getPopupContainer={() =>
                                  document.getElementById("add-rule-contaitner-id")
                                }
                                value={
                                  (d?.negative_criteria || []).length > 0
                                    ? "yes"
                                    : "no"
                                }
                                onChange={(e) =>
                                  toggleNegativeCriteria(i, e === "yes")
                                }
                                options={[
                                  { label: "No", value: "no" },
                                  {
                                    label: "Yes, block wasteful terms",
                                    value: "yes",
                                  },
                                ]}
                              />
                            </div>
                          </div>

                          {(d?.negative_criteria || []).length > 0 && (
                            <div className="border border-gray-300 border-dashed rounded p-4 mb-2">
                              <div className="row g-5 mb-4">
                                <div className="col-12 col-md-4">
                                  <label className="fw-bolder mb-1 text-gray-700">
                                    Negative match type
                                  </label>
                                  <Select
                                    mode="multiple"
                                    style={{ width: "100%" }}
                                    size="large"
                                    placeholder="Negative match type(s)"
                                    getPopupContainer={() =>
                                      document.getElementById(
                                        "add-rule-contaitner-id"
                                      )
                                    }
                                    value={
                                      d?.move_to_negative_targeting_type?.length
                                        ? d.move_to_negative_targeting_type
                                        : ["NEGATIVE_EXACT"]
                                    }
                                    onChange={(e) =>
                                      updateSubRuleField(
                                        i,
                                        "move_to_negative_targeting_type",
                                        e
                                      )
                                    }
                                    options={[
                                      {
                                        label: "Negative Exact",
                                        value: "NEGATIVE_EXACT",
                                      },
                                      {
                                        label: "Negative Phrase",
                                        value: "NEGATIVE_PHRASE",
                                      },
                                    ]}
                                  />
                                </div>
                                <div className="col-12 col-md-8">
                                  <label className="fw-bolder mb-1 text-gray-700">
                                    Add negatives to campaigns
                                  </label>
                                  <Select
                                    mode="multiple"
                                    maxTagCount="responsive"
                                    style={{ width: "100%" }}
                                    size="large"
                                    allowClear
                                    placeholder="Select campaigns"
                                    getPopupContainer={() =>
                                      document.getElementById(
                                        "add-rule-contaitner-id"
                                      )
                                    }
                                    filterOption={(input, option) =>
                                      String(option?.label ?? "")
                                        .toLowerCase()
                                        .includes(input.toLowerCase())
                                    }
                                    value={d?.move_to_negative_targeting_ids || []}
                                    onChange={(e) =>
                                      updateSubRuleField(
                                        i,
                                        "move_to_negative_targeting_ids",
                                        e
                                      )
                                    }
                                    options={[
                                      // Same value as NEGATE_IN_SOURCE_CAMPAIGN on the server.
                                      { label: "The campaign where the term wasted money", value: "__source__" },
                                      ...(campaign_list?.map((c) => ({
                                        label: c?.campaign_name,
                                        value: c?.campaign_id,
                                      })) ?? []),
                                    ]}
                                  />
                                </div>
                              </div>

                              <label className="fw-bolder mb-2 text-gray-700">
                                Wasteful-term criteria
                              </label>
                              {(d?.negative_criteria || []).map((s, j) => (
                                <div
                                  className="row g-5 mb-3 align-items-center"
                                  key={`neg_${i}_${j}`}
                                >
                                  <div className="col-md-1 text-center">
                                    <label className="fs-5 fw-bold mb-0 d-flex">
                                      {j !== 0 && <div>And</div>}&nbsp;
                                      <div>If</div>
                                    </label>
                                  </div>
                                  <div className="col-md-3">
                                    <Select
                                      placeholder="Attribute"
                                      allowClear
                                      getPopupContainer={(triggerNode) =>
                                        triggerNode.parentNode as HTMLElement
                                      }
                                      value={s?.attribute}
                                      options={attributeOptionsFor(
                                        d?.rule_type
                                      )?.map((a) => ({
                                        label: a?.label,
                                        value: a?.key,
                                      }))}
                                      onChange={(e) =>
                                        updateNegCriteriaField(i, j, "attribute", e)
                                      }
                                      style={{ width: "100%" }}
                                    />
                                  </div>
                                  <div className="col-md-2 px-0">
                                    <Select
                                      allowClear
                                      placeholder="Measurement Type"
                                      getPopupContainer={(triggerNode) =>
                                        triggerNode.parentNode as HTMLElement
                                      }
                                      value={s?.measurement_type}
                                      options={[
                                        { label: "In total", value: "in_total" },
                                        {
                                          label: "On average per day",
                                          value: "aveg",
                                        },
                                      ]}
                                      onChange={(e) =>
                                        updateNegCriteriaField(
                                          i,
                                          j,
                                          "measurement_type",
                                          e
                                        )
                                      }
                                      style={{ width: "100%" }}
                                    />
                                  </div>
                                  <div className="col-md-2">
                                    <Select
                                      placeholder="Operator"
                                      getPopupContainer={(triggerNode) =>
                                        triggerNode.parentNode as HTMLElement
                                      }
                                      allowClear
                                      value={s?.operator}
                                      onChange={(e) =>
                                        updateNegCriteriaField(i, j, "operator", e)
                                      }
                                      options={(
                                        dropdownList?.operators || []
                                      )?.map((op) => ({
                                        label: op,
                                        value: op,
                                      }))}
                                      style={{ width: "100%" }}
                                    />
                                  </div>
                                  <div className="col-md-2 ps-0">
                                    <Input
                                      placeholder="Value"
                                      value={s?.value}
                                      onChange={(e) => {
                                        const inputValue = e.target.value;
                                        const isNonNegativeNumber =
                                          /^(\d*\.?\d+|\d+\.?\d*)$/.test(
                                            inputValue
                                          );
                                        if (
                                          isNonNegativeNumber ||
                                          inputValue === ""
                                        ) {
                                          updateNegCriteriaField(
                                            i,
                                            j,
                                            "value",
                                            inputValue
                                          );
                                        }
                                      }}
                                    />
                                  </div>
                                  <div className="col-md-2 px-0">
                                    <div className="d-flex">
                                      {(d?.negative_criteria || []).length < 5 && (
                                        <span
                                          onClick={() => addNegCriteria(i)}
                                          className="btn btn-light-info btn-sm btn-icon me-3"
                                        >
                                          <i className="fa fa-plus" />
                                        </span>
                                      )}
                                      {(d?.negative_criteria || []).length > 1 && (
                                        <span
                                          className="btn btn-light-danger btn-sm btn-icon"
                                          onClick={() => removeNegCriteria(i, j)}
                                        >
                                          <i className="fa fa-minus" />
                                        </span>
                                      )}
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          )}
                        </Panel>
                      </Collapse>
                    )}
                    {details?.rule_type !== "search_term" && (
                    <>
                    <Collapse
                      activeKey={[CollapseKey]}
                      accordion={true}
                      onChange={(key) => {
                        setCollapseKeyChange(
                          Array.isArray(key) ? key[0] ?? "" : key
                        );
                      }}
                      className="border border-gray-300 bg-gray-100 border-dashed rounded mb-2 commonCollapseDiv"
                    >
                      <Panel
                        header={
                          <>
                            <h3 className="fs-4 fw-semibold mb-0 ms-4">
                              Action
                            </h3>
                          </>
                        }
                        key={`action_${i}`}
                      >
                        <>
                          <div className="row">
                            <div className="col-4">
                              <Select
                                placeholder="Select Action"
                                onChange={(e) => {
                                  updateBidChangeType(i, e);
                                }}
                                value={d?.bid_change_type}
                                options={
                                  d?.rule_type === "campaigns"
                                    ? ruleCampaignDD
                                    : d?.rule_type === "portfolios"
                                    ? rulePortfolioDD
                                    : hasNonSp
                                    ? ruleKeywordDD.filter(
                                        (o) =>
                                          o.value !== "paused" &&
                                          o.value !== "enabled"
                                      )
                                    : ruleKeywordDD
                                }
                                getPopupContainer={(triggerNode) =>
                                  triggerNode.parentNode as HTMLElement
                                }
                                style={{ width: "100%" }}
                              />
                            </div>
                            {d?.bid_change_type !== "paused" &&
                            d?.bid_change_type !== "enabled" &&
                            d?.bid_change_type !== "do_nothing" ? (
                              <>
                                <div className="col-4">
                                  <Input
                                    placeholder="Enter value"
                                    onChange={(e) => {
                                      updateBidChangeValue(i, e.target.value);
                                    }}
                                    value={d?.bid_value}
                                    style={{ width: "100%" }}
                                    size="middle"
                                  />
                                </div>
                                <div className="col-4">
                                  <Input
                                    placeholder={`Enter ${
                                      d?.bid_change_type ===
                                        "decrease_bids_percent" ||
                                      d?.bid_change_type ===
                                        "decrease_bids_value"
                                        ? "min"
                                        : "max"
                                    } value`}
                                    onChange={(e) => {
                                      updateBidMinMaxValue(i, e.target.value);
                                    }}
                                    value={d?.max_bid}
                                    style={{ width: "100%" }}
                                    size="middle"
                                  />
                                </div>
                              </>
                            ) : (
                              ""
                            )}
                          </div>
                          {(d?.bid_change_type === "decrease_bids_percent" ||
                            d?.bid_change_type === "decrease_bids_value") && (
                            <div className="mt-2">
                              <Alert
                                type="warning"
                                showIcon
                                message={
                                  <>
                                    <strong>Min Bid Floor:</strong> Keywords
                                    whose current bid is already at or below the
                                    min value will be{" "}
                                    <strong>skipped</strong>, the rule will
                                    never raise a bid.
                                  </>
                                }
                              />
                            </div>
                          )}
                        </>
                      </Panel>
                    </Collapse>
                    <Collapse
                      activeKey={[CollapseKey]}
                      accordion={true}
                      onChange={(key) => {
                        setCollapseKeyChange(
                          Array.isArray(key) ? key[0] ?? "" : key
                        );
                      }}
                      className="border border-gray-300 bg-gray-100 border-dashed rounded mb-2 commonCollapseDiv"
                    >
                      <Panel
                        header={
                          <>
                            <h3 className="fs-4 fw-semibold mb-0 ms-4">
                              Time Periods
                            </h3>
                          </>
                        }
                        key={`time_period_${i}`}
                      >
                        <>
                          <div className="mt-5">
                            <Radio.Group
                              value={d?.time_periods?.type}
                              onChange={(e) => {
                                if (e.target.value === "date_range") {
                                  setBasicInfo((prevBasicInfo) => {
                                    const newObj = {
                                      type: "date_range", // date_range, lookback_period, month_to_date, week_to_date
                                      days: 0,
                                      delay_days: 0,
                                      start_date: dayjs(),
                                      end_date: dayjs().add(30, "d"),
                                    };
                                    const updatedBasicInfo = [...prevBasicInfo];
                                    updatedBasicInfo[i].time_periods = newObj;
                                    return updatedBasicInfo;
                                  });
                                } else if (
                                  e.target.value === "lookback_period"
                                ) {
                                  setBasicInfo((prevBasicInfo) => {
                                    const newObj = {
                                      type: "lookback_period", // date_range, lookback_period, month_to_date, week_to_date
                                      days: 0,
                                      delay_days: 0,
                                      start_date: null,
                                      end_date: null,
                                    };
                                    const updatedBasicInfo = [...prevBasicInfo];
                                    updatedBasicInfo[i].time_periods = newObj;
                                    return updatedBasicInfo;
                                  });
                                  updateTimePeriodsStartDate(i, "");
                                  updateTimePeriodsEndDate(i, "");
                                } else if (
                                  e.target.value === "month_to_date" ||
                                  e.target.value === "week_to_date"
                                ) {
                                  setBasicInfo((prevBasicInfo) => {
                                    const newObj = {
                                      type: e.target.value, // date_range, lookback_period, month_to_date, week_to_date
                                      days: 0,
                                      delay_days: 0,
                                      start_date: null,
                                      end_date: null,
                                    };
                                    const updatedBasicInfo = [...prevBasicInfo];
                                    updatedBasicInfo[i].time_periods = newObj;
                                    return updatedBasicInfo;
                                  });
                                  updateTimePeriodsStartDate(i, "");
                                  updateTimePeriodsEndDate(i, "");
                                }
                              }}
                              name="Time_Periods"
                            >
                              <Space direction="vertical">
                                <Radio value={"date_range"}>
                                  <div className="row align-items-center">
                                    <div className="col-12 px-5">
                                      <div className="">
                                        <label className="fw-bolder mb-0 fs-6 me-3">
                                          Date Range
                                        </label>
                                        <div className="position-relative">
                                          <DatePicker.RangePicker
                                            disabled={
                                              d?.time_periods?.type !==
                                              "date_range"
                                            }
                                            value={
                                              d?.time_periods?.start_date &&
                                              d?.time_periods?.end_date
                                                ? [
                                                    dayjs(
                                                      d?.time_periods
                                                        ?.start_date,
                                                      "YYYY-MM-DD"
                                                    ),
                                                    dayjs(
                                                      d?.time_periods?.end_date,
                                                      "YYYY-MM-DD"
                                                    ),
                                                  ]
                                                : null
                                            }
                                            onChange={(e) => {
                                              updateTimePeriodsStartDate(
                                                i,
                                                e
                                                  ? dayjs(e?.[0]).format(
                                                      "YYYY-MM-DD"
                                                    )
                                                  : ""
                                              );
                                              updateTimePeriodsEndDate(
                                                i,
                                                e
                                                  ? dayjs(e?.[1]).format(
                                                      "YYYY-MM-DD"
                                                    )
                                                  : ""
                                              );
                                            }}
                                            getPopupContainer={(triggerNode) =>
                                              triggerNode.parentNode as HTMLElement
                                            }
                                            suffixIcon={
                                              <i className="ki-duotone ki-calendar-8 fs-1 ms-2 me-0">
                                                <span className="path1" />
                                                <span className="path2" />
                                                <span className="path3" />
                                                <span className="path4" />
                                                <span className="path5" />
                                                <span className="path6" />
                                              </i>
                                            }
                                            className=" text-gray-600 fw-bold"
                                          />
                                        </div>
                                      </div>
                                    </div>
                                  </div>
                                </Radio>
                                <div className="separator separator-dashed"></div>
                                <Radio value={"lookback_period"}>
                                  <>
                                    <div className="row  align-items-center">
                                      <div className="col-12 px-5">
                                        <div className="">
                                          <label className="fw-bolder mb-0 fs-6 me-3">
                                            Lookback period
                                          </label>
                                          <div className="d-flex ">
                                            <div>
                                              <label className="fw-bolder mb-0 fs-6 me-3">
                                                Days
                                              </label>
                                              <Select
                                                onClick={(e) => {
                                                  e.preventDefault();
                                                }}
                                                disabled={
                                                  d?.time_periods?.type !==
                                                  "lookback_period"
                                                }
                                                onChange={(e) => {
                                                  setBasicInfo(
                                                    (prevBasicInfo) => {
                                                      const updatedBasicInfo = [
                                                        ...prevBasicInfo,
                                                      ];
                                                      updatedBasicInfo[
                                                        i
                                                      ].time_periods.days = e;

                                                      return updatedBasicInfo;
                                                    }
                                                  );
                                                }}
                                                value={
                                                  d?.time_periods?.days || null
                                                }
                                                style={{ width: "200px" }}
                                                placeholder="Select"
                                                options={Array(90)
                                                  .fill(null)
                                                  .map((d, i) => {
                                                    return {
                                                      label: i + 1,
                                                      value: i + 1,
                                                    };
                                                  })}
                                                getPopupContainer={(
                                                  triggerNode
                                                ) => triggerNode.parentNode as HTMLElement}
                                              />
                                            </div>
                                            <div className="ms-4">
                                              <label className="fw-bolder mb-0 fs-6 me-3">
                                                Delay days
                                              </label>
                                              <Select
                                                onClick={(e) => {
                                                  e.preventDefault();
                                                }}
                                                disabled={
                                                  d?.time_periods?.type !==
                                                  "lookback_period"
                                                }
                                                onChange={(e) => {
                                                  setBasicInfo(
                                                    (prevBasicInfo) => {
                                                      const updatedBasicInfo = [
                                                        ...prevBasicInfo,
                                                      ];
                                                      updatedBasicInfo[
                                                        i
                                                      ].time_periods.delay_days =
                                                        e;

                                                      return updatedBasicInfo;
                                                    }
                                                  );
                                                }}
                                                value={
                                                  d?.time_periods?.delay_days ??
                                                  null
                                                }
                                                style={{ width: "200px" }}
                                                placeholder="Select"
                                                options={[
                                                  { label: "0 (no delay)", value: 0 },
                                                  ...Array(90)
                                                    .fill(null)
                                                    .map((d, i) => {
                                                      return {
                                                        label: i + 1,
                                                        value: i + 1,
                                                      };
                                                    }),
                                                ]}
                                                getPopupContainer={(
                                                  triggerNode
                                                ) => triggerNode.parentNode as HTMLElement}
                                              />
                                            </div>
                                          </div>
                                        </div>
                                      </div>
                                    </div>
                                  </>
                                </Radio>
                                <div className="separator separator-dashed"></div>
                                <Radio value={"month_to_date"}>
                                  <>
                                    <div className="row">
                                      <div className="col-12 px-5">
                                        <label className="fw-bolder mb-0 fs-6 me-3">
                                          Month to date
                                        </label>
                                      </div>
                                    </div>
                                  </>
                                </Radio>
                                <div className="separator separator-dashed"></div>
                                <Radio value={"week_to_date"}>
                                  <>
                                    <div className="row">
                                      <div className="col-12 px-5">
                                        <label className="fw-bolder mb-0 fs-6 me-3">
                                          Week to date
                                        </label>
                                      </div>
                                    </div>
                                  </>
                                </Radio>
                              </Space>
                            </Radio.Group>
                          </div>
                        </>
                      </Panel>
                    </Collapse>
                    </>
                    )}
                    {!isAgencyBroadcast && <Collapse
                      activeKey={[CollapseKey]}
                      accordion={true}
                      onChange={(key) => {
                        setCollapseKeyChange(
                          Array.isArray(key) ? key[0] ?? "" : key
                        );
                      }}
                      className="border border-gray-300 bg-gray-100 border-dashed rounded mb-2 commonCollapseDiv"
                    >
                      <Panel
                        header={
                          <>
                            <h3 className="fs-4 fw-semibold mb-0 ms-4">
                              Exclude Campaign
                            </h3>
                          </>
                        }
                        key={`exclude_campaign_${i}`}
                      >
                        <>
                          <div className="row">
                            <div className="col-6">
                              <div className="position-relative mr-4">
                                <label className="fw-bolder mb-1 text-primary">
                                  Campaign
                                </label>
                                <Select
                                  mode="multiple"
                                  maxTagCount="responsive"
                                  //   loading={allCampaignListLoading}
                                  getPopupContainer={(triggerNode) =>
                                    triggerNode.parentNode as HTMLElement
                                  }
                                  filterOption={(input, option) =>
                                    String(option?.label ?? "")
                                      .toLowerCase()
                                      .includes(input.toLowerCase())
                                  }
                                  style={{ width: "100%" }}
                                  size="large"
                                  value={d?.exclude_campaigns?.map(
                                    (d) => d?.campaign_id
                                  )}
                                  onChange={(e, _) => {
                                    const newArray = [];
                                    _.forEach((item) => {
                                      newArray.push({
                                        campaign_type: item?.campaign_type,
                                        campaign_name: item.label,
                                        campaign_id: item.value,
                                      });
                                    });
                                    setBasicInfo((prevBasicInfo) => {
                                      // Create a copy of the previous state
                                      const updatedBasicInfo = [
                                        ...prevBasicInfo,
                                      ];
                                      // Update the max_bid in the first element of the array (assuming you want to update the first element)
                                      updatedBasicInfo[i].exclude_campaigns =
                                        newArray;
                                      // Return the updated state
                                      return updatedBasicInfo;
                                    });
                                  }}
                                  placeholder="Select Campaigns"
                                  options={campaign_list?.map((d) => {
                                    return {
                                      label: d?.campaign_name,
                                      value: d?.campaign_id,
                                      ...d,
                                    };
                                  })}
                                />
                              </div>
                            </div>
                          </div>
                        </>
                      </Panel>
                    </Collapse>}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </Modal.Body>
      <Modal.Footer>
        <button
          type="button"
          className="btn btn-light-danger fs-7"
          onClick={onHide}
        >
          Close
        </button>
        <button
          type="button"
          className="btn btn-primary fs-7"
          disabled={sending}
          onClick={() => {
            const data = {
              ...details,
              campaign_list: [],
              marketplace_id: selectedMarketplace,
              sub_rules: basicInfo,
              delete_sub_rules: delete_sub_rules,
            };
            const isValid = checkValidation(details, basicInfo);
            console.log(data, isValid, "data-----T");
            if (isValid) {
              setSending(true);
              CreateRuleAction(data).catch((err) => {
                setSending(false);
                DisplayNotification("error", "Error", err?.message || "Something went wrong");
              });
            }
          }}
        >
          {sending ? (
            <span className="indicator-progress" style={{ display: "block" }}>
              Please wait...
              <span className="spinner-border spinner-border-sm align-middle ms-2" />
            </span>
          ) : (
            <span className="indicator-label">
              {isAgencyBroadcast
                ? (rule_details?.id ? "Save & Re-broadcast" : "Broadcast to All Clients")
                : "Save Rule"}
            </span>
          )}
        </button>
      </Modal.Footer>
    </Modal>
    </>
  );
}

export default AddRuleBookModal;
