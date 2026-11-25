import { Spin, Tag, Tooltip } from "antd";
import { useEffect, useState } from "react";
import dayjs from "dayjs";
import { httpClient } from "../../../../core/api/httpClient";
import type { DaypartingStatus } from "./dayparting-panel";

/**
 * What Autopilot is running, and what it was told to do.
 *
 * Three cards (four with day parting), side by side, each answering the same five things in the same order: what it
 * is, whether it is live, what it was set to, what it has done, and where to go next. Stacked
 * rows read as a list of settings on one thing; side by side they read as what they are —
 * three independent automations, each of which can be on or off on its own.
 *
 * SAYING THE SETTINGS BACK is what makes a card trustworthy. "Set up" is a claim; "Target
 * ACoS 20% · bids between $0.20 and $2.50" is the thing itself, and a seller who sees a
 * figure they did not expect finds out here rather than three weeks into a bad month. Every
 * card carries its own line, with a Change beside it.
 *
 * THE STATES ARE FOUR, not two. "Not set up" and "Running" leave out the two a new account
 * actually spends its first week in: configured but waiting for the first plan, and written
 * but not yet applied. Both used to render as "Not set up", so a seller who had just finished
 * setting something up was told they had not.
 */

export interface HarvestSummary {
  id: number;
  status: string;
  /** harvested + blocked (older servers send only this). */
  applied: number;
  /** Keywords / product targets added. */
  harvested?: number;
  /** Search terms blocked (negative keywords and negative ASINs). */
  blocked?: number;
  previewed: number;
  lastRun: number | null;
}

interface Summary {
  harvest: HarvestSummary | null;
  /** Autopilot's own rule, or (owned false) the seller's switched-on rule for every product. */
  stock:   { id: number; status: string; pauseBelowDays: number | null; resumeAtDays: number | null; name?: string; owned?: boolean } | null;
  strategies: { active: number };
}

/** Running · Ready, not started · Rules will appear shortly · Not set up. */
type State = "live" | "staged" | "pending" | "none";

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * The harvesting card's result line. Blocks and additions are counted apart: the card used
 * to call 79 blocked search terms "79 keywords added".
 */
export function harvestResultText(h: HarvestSummary | null, configured: boolean): string {
  if (!h) return configured ? "Starts with your first plan" : "-";
  if (h.applied > 0) {
    const when = h.lastRun ? ` · ${dayjs(h.lastRun * 1000).format("DD MMM")}` : "";
    // An older server sends only the total; it can no longer be called "added".
    if (h.harvested == null && h.blocked == null) return `${plural(h.applied, "change", "changes")} made${when}`;
    const blocked = h.blocked ?? 0;
    const added = h.harvested ?? 0;
    return `${plural(blocked, "search term", "search terms")} blocked, ${plural(added, "keyword", "keywords")} added${when}`;
  }
  return h.previewed > 0 ? `${h.previewed} previewed, none added yet` : "Nothing yet";
}

const StateTag = ({ state }: { state: State }) => {
  if (state === "live") return <Tag color="success" className="m-0">Running</Tag>;
  if (state === "staged") return (
    <Tooltip title="The rule exists but is not live yet, apply the plan it came from to start it.">
      <Tag color="warning" className="m-0">Ready, not started</Tag>
    </Tooltip>
  );
  if (state === "pending") return (
    <Tooltip title="Your settings are saved. The rule is written with the next plan, prepared weekly, or whenever you press Plan now.">
      <Tag color="processing" className="m-0">Rules will appear shortly</Tag>
    </Tooltip>
  );
  return <Tag className="m-0">Not set up</Tag>;
};

const Card = ({
  title, hint, state, settingLine, result, onViewPlans, onSetUp, setUpLabel, disabled, disabledNote,
  colClass = "col-12 col-lg-4",
}: {
  title: string;
  hint: string;
  state: State;
  /** The saved values, in the seller's own numbers. Null before anything is saved. */
  settingLine: string | null;
  result: string;
  onViewPlans: () => void;
  onSetUp: () => void;
  setUpLabel: string;
  disabled?: boolean;
  disabledNote?: string;
  colClass?: string;
}) => (
  <div className={colClass}>
    {/* h-100 on the card inside the column, so three different text lengths still line their
        buttons up along one bottom edge instead of floating at three heights. */}
    <div className="card border border-dashed h-100 shadow-none">
      <div className="card-body d-flex flex-column p-5">
        {/* Stacked, not title-and-tag on one line. The status is the thing a seller came to
            read, and a tag floated to the right edge is scanned as decoration. */}
        <div className="fw-bold fs-5 mb-2">{title}</div>
        <div className="mb-3"><StateTag state={disabled ? "none" : state} /></div>

        {!disabled && settingLine && (
          <div className="border border-dashed rounded px-3 py-2 mb-3 fs-8">
            {settingLine}
            {" · "}
            <button
              type="button"
              className="btn btn-link p-0 align-baseline fs-8 fw-semibold"
              onClick={onSetUp}
            >
              change
            </button>
          </div>
        )}

        <div className="fs-7 fw-semibold mb-2">{disabled ? "Off" : result}</div>

        <div className="text-muted fs-8 mb-4 flex-grow-1">
          {disabled ? disabledNote : hint}
        </div>

        <div className="d-flex gap-2 mt-auto">
          {/* Stays on this page — it switches the tabs below rather than navigating away.
              The point of the page is that none of this lives somewhere else. */}
          <button className="btn btn-sm btn-light flex-grow-1 py-2 px-2" onClick={onViewPlans}>
            View plans
          </button>
          <button className="btn btn-sm btn-light-primary flex-grow-1 py-2 px-2" onClick={onSetUp}>
            {setUpLabel}
          </button>
        </div>
      </div>
    </div>
  </div>
);

const AutomationStatus = ({
  marketplaceId,
  settings,
  currencySign,
  refreshKey,
  onSetUpBid,
  onSetUpHarvest,
  onSetUpStock,
  onViewPlans,
  dayparting,
  onSetUpDayparting,
}: {
  marketplaceId: string | null;
  settings: any;
  currencySign: string;
  refreshKey?: number;
  // The three dialogs are owned by the page, not by this card: two of them are reused from
  // other pages and need data this card has no reason to fetch, and keeping them above means
  // saving in any of them refreshes everything at once rather than three cards separately.
  onSetUpBid: () => void;
  onSetUpHarvest: () => void;
  onSetUpStock: () => void;
  /** Switches the tabs below to Plans, on that feature's own sub-tab. */
  onViewPlans: (feature: "bid" | "harvesting" | "stock" | "dayparting") => void;
  /** Present only for accounts on the hourly data feed; adds a fourth card. */
  dayparting?: DaypartingStatus | null;
  onSetUpDayparting?: () => void;
}) => {
  const [data, setData] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!marketplaceId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    httpClient
      .get<any>("autopilot/automation", { marketplace_id: marketplaceId }, true)
      .then((res: any) => {
        if (cancelled) return;
        setData(res?.status ? (res?.data?.data ?? null) : null);
        setFailed(!res?.status);
      })
      .catch(() => { /* the rest of the page still works */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [marketplaceId, refreshKey]);

  if (loading) return <div className="text-center py-8"><Spin /></div>;
  if (failed) return <div className="text-muted fs-7 py-4">Could not load what Autopilot is running. Please reload the page.</div>;
  if (!data) return null;

  const harvestOn = settings?.harvesting_enabled !== false;
  const negateOn = settings?.negation_enabled !== false;
  const h = data.harvest;
  const stock = data.stock;

  // ── Bid strategies ─────────────────────────────────────────────────────────
  const bidConfigured = Boolean(settings?.target_acos && settings?.bid_floor && settings?.bid_ceiling);
  const bidState: State = data.strategies.active > 0 ? "live" : bidConfigured ? "pending" : "none";
  const bidLine = bidConfigured
    ? `Target ACoS ${settings.target_acos}% · bids between ${currencySign}${settings.bid_floor} and ${currencySign}${settings.bid_ceiling}`
    : null;

  // ── Keyword harvesting ─────────────────────────────────────────────────────
  // "Configured" means the thresholds were saved, which is not the same as the rule existing:
  // harvesting needs campaigns to harvest FROM, so the rule is written with the first plan.
  // That gap is the whole reason the "pending" state exists.
  const harvestConfigured = Boolean(settings?.harvest_min_clicks || settings?.harvest_max_acos_multiple);
  const harvestState: State =
    h?.status === "ACTIVE" ? "live" : h ? "staged" : harvestConfigured ? "pending" : "none";
  const harvestLine = harvestConfigured
    ? [
        `Promote after ${settings.harvest_min_clicks ?? 10} clicks`,
        negateOn ? `negate after ${settings.negation_min_clicks_no_sale ?? 15} with no sale` : "negation off",
      ].join(" · ")
    : null;
  const harvestResult = harvestResultText(h, harvestConfigured);

  // ── Stock rules ────────────────────────────────────────────────────────────
  const stockState: State = stock ? (stock.status === "ACTIVE" ? "live" : "staged") : "none";
  const stockLine = [
    stock && stock.owned === false ? `Your rule "${stock.name}"` : null,
    stock?.pauseBelowDays
      ? `Pause below ${stock.pauseBelowDays} days of cover` + (stock.resumeAtDays ? ` · back at ${stock.resumeAtDays}` : "")
      : null,
  ].filter(Boolean).join(" · ") || null;

  // ── Day parting ────────────────────────────────────────────────────────────
  const dp = dayparting ?? null;
  const dpPlan = dp?.latest_plan ?? null;
  const dpCampaigns = dpPlan?.plan?.campaigns?.length ?? 0;
  const dpState: State = !dp?.dayparting_enabled
    ? "none"
    : dpPlan?.status === "applied" ? "live" : dpPlan?.status === "staged" ? "staged" : "pending";
  const dpResult = !dp?.dayparting_enabled
    ? "-"
    : dpState === "live"
      ? `${dpCampaigns} campaign schedule${dpCampaigns === 1 ? "" : "s"} live`
      : dpState === "staged"
        ? "A plan is waiting for your approval"
        : dp.ready
          ? "First plan on the next weekly run"
          : `Collecting hourly data: ${dp.data_days} of ${dp.required_days} days`;
  const dpLine = dp?.dayparting_enabled
    ? `Bids between ×${settings?.dayparting_min_mult ?? 0.6} and ×${settings?.dayparting_max_mult ?? 1.4} of normal, by hour`
    : null;
  // Four cards fit a wide screen in one row; on narrower ones they pair up.
  const col = dp ? "col-12 col-md-6 col-xl-3" : "col-12 col-lg-4";

  return (
    <div className="card mb-5 mb-xl-8">
      <div className="card-header align-items-center">
        <div className="card-title flex-column">
          <h3 className="fw-bold mb-1">What Autopilot is running</h3>
          <span className="text-muted fs-8">
            Everything it manages for this marketplace, what you set it to, and what it has done.
          </span>
        </div>
      </div>
      <div className="card-body pt-2">
        <div className="row g-5">
          <Card
            title="Bid strategies"
            hint="Keeps each campaign near your target ACoS, within your bid floor and ceiling."
            state={bidState}
            settingLine={bidLine}
            result={
              data.strategies.active > 0
                ? `${data.strategies.active} strateg${data.strategies.active === 1 ? "y" : "ies"} live`
                : bidConfigured ? "Starts with your next plan" : "-"
            }
            onViewPlans={() => onViewPlans("bid")}
            onSetUp={onSetUpBid}
            setUpLabel={bidConfigured ? "Change targets" : "Add a rule with our AI"}
            colClass={col}
          />

          <Card
            title="Keyword harvesting"
            hint="Promotes search terms that are already converting, and negates ones burning clicks without a sale."
            state={harvestState}
            settingLine={harvestLine}
            result={harvestResult}
            onViewPlans={() => onViewPlans("harvesting")}
            onSetUp={onSetUpHarvest}
            setUpLabel={harvestConfigured ? "Change settings" : "Set it up"}
            disabled={!harvestOn}
            disabledNote="Switched off in your Autopilot settings."
            colClass={col}
          />

          <Card
            title="Stock rules"
            hint="Pauses ads for products about to run out, and brings them back when restocked."
            state={stockState}
            settingLine={stockLine}
            result={
              stock
                ? stock.status === "ACTIVE" ? "Watching your stock" : "Not started"
                : "None yet"
            }
            onViewPlans={() => onViewPlans("stock")}
            onSetUp={onSetUpStock}
            setUpLabel={stock ? "Add another" : "Set it up"}
            colClass={col}
          />

          {dp && onSetUpDayparting && (
            <Card
              title="Day parting"
              hint="Raises bids in the hours each campaign converts best and lowers them in the weak ones, learned from its own hourly data."
              state={dpState}
              settingLine={dpLine}
              result={dpResult}
              onViewPlans={() => onViewPlans("dayparting")}
              onSetUp={onSetUpDayparting}
              setUpLabel={dp.dayparting_enabled ? "Change settings" : "Set it up"}
              colClass={col}
            />
          )}
        </div>
      </div>
    </div>
  );
};

export default AutomationStatus;
