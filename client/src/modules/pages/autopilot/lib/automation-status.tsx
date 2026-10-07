import { Spin, Tag, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import { httpClient } from "../../../../core/api/httpClient";

/**
 * What Autopilot is actually running, in the seller's own terms.
 *
 * The page showed the bid settings and the plan history and nothing else, so a seller who
 * switched on all three automations during setup could see evidence of exactly one of them.
 * Keyword harvesting and stock rules ran — or silently did not — with nothing on screen
 * either way.
 *
 * Three cards, side by side, each answering the same four things in the same order: what it
 * is, whether it is live, what it has done, and where to go to look at it or add to it.
 * Stacked rows read as a list of settings on one thing; side by side they read as what they
 * are — three independent automations, each of which can be on or off on its own.
 *
 * "Set up but not live" is a real and common state — in manual-approval mode a plan's rules
 * exist as soon as it is prepared and only start working once it is applied — so it is shown
 * as its own thing rather than collapsed into "off".
 */

interface Summary {
  harvest: { id: number; status: string; applied: number; previewed: number; lastRun: number | null } | null;
  stock:   { id: number; status: string } | null;
  strategies: { active: number };
}

const StateTag = ({ status }: { status: string | null }) => {
  if (status === "ACTIVE") return <Tag color="success" className="m-0">Running</Tag>;
  if (status) return (
    <Tooltip title="The rule exists but is not live yet — apply the plan it came from to start it.">
      <Tag color="warning" className="m-0">Ready, not started</Tag>
    </Tooltip>
  );
  return <Tag className="m-0">Not set up</Tag>;
};

/**
 * One automation.
 *
 * Both actions are always present, never swapped for one another by state. "View rules" on
 * an account with nothing set up still goes somewhere useful — the page where that kind of
 * rule lives — and hiding it until something exists stops a seller going to look at what
 * they would be creating before they create it.
 */
const Card = ({
  title, hint, status, result, onView, onAdd, addLabel, disabled, disabledNote,
}: {
  title: string;
  hint: string;
  status: string | null;
  result: string;
  onView: () => void;
  onAdd: () => void;
  addLabel: string;
  disabled?: boolean;
  disabledNote?: string;
}) => (
  <div className="col-12 col-lg-4">
    {/* h-100 on the card inside the column, so three different text lengths still line their
        buttons up along one bottom edge instead of floating at three heights. */}
    <div className="card border border-dashed h-100 shadow-none">
      <div className="card-body d-flex flex-column p-5">
        {/* Stacked, not title-and-tag on one line. The status is the thing a seller came to
            read, and a tag floated to the right edge is scanned as decoration. */}
        <div className="fw-bold fs-5 mb-2">{title}</div>
        <div className="mb-3"><StateTag status={disabled ? null : status} /></div>

        <div className="fs-7 fw-semibold mb-2">{disabled ? "Off" : result}</div>

        <div className="text-muted fs-8 mb-4 flex-grow-1">
          {disabled ? disabledNote : hint}
        </div>

        <div className="d-flex gap-2 mt-auto">
          <button className="btn btn-sm btn-light flex-grow-1 py-2 px-2" onClick={onView}>
            View rules
          </button>
          <button className="btn btn-sm btn-light-primary flex-grow-1 py-2 px-2" onClick={onAdd}>
            {addLabel}
          </button>
        </div>
      </div>
    </div>
  </div>
);

const AutomationStatus = ({
  marketplaceId,
  settings,
  refreshKey,
  onAddBid,
  onAddHarvest,
  onAddStock,
}: {
  marketplaceId: string | null;
  settings: any;
  refreshKey?: number;
  // The three dialogs are owned by the page, not by this card: two of them are reused from
  // other pages and need data this card has no reason to fetch, and keeping them above means
  // saving in any of them refreshes everything at once rather than three cards separately.
  onAddBid: () => void;
  onAddHarvest: () => void;
  onAddStock: () => void;
}) => {
  const navigate = useNavigate();
  const [data, setData] = useState<Summary | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    if (!marketplaceId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    httpClient
      .get<any>("autopilot/automation", { marketplace_id: marketplaceId }, true)
      .then((res: any) => { if (!cancelled) setData(res?.data?.data ?? null); })
      .catch(() => { /* the rest of the page still works */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [marketplaceId, refreshKey]);

  if (loading) return <div className="text-center py-8"><Spin /></div>;
  if (!data) return null;

  const mode = settings?.mode ?? "off";
  const harvestOn = settings?.harvesting_enabled !== false;
  // Bid strategies need a target and a range before anything can be planned, so the button
  // says which of the two things it is about to do.
  const configured = Boolean(settings?.target_acos && settings?.bid_floor && settings?.bid_ceiling);
  const stockRule = data.stock;
  const h = data.harvest;

  const harvestResult = h
    ? h.applied > 0
      ? `${h.applied} keyword${h.applied === 1 ? "" : "s"} added${h.lastRun ? ` · ${dayjs(h.lastRun * 1000).format("MMM DD")}` : ""}`
      : h.previewed > 0
        ? `${h.previewed} previewed, none added yet`
        : "Nothing yet"
    : mode === "off"
      ? "—"
      // The commonest state for a new account, and the one most likely to be read as
      // broken: harvesting needs search-term data, which arrives with the first plan.
      : "Starts with your first plan";

  return (
    <div className="card mb-5 mb-xl-8">
      <div className="card-header align-items-center">
        <div className="card-title flex-column">
          <h3 className="fw-bold mb-1">What Autopilot is running</h3>
          <span className="text-muted fs-8">
            Everything it manages for this marketplace, and what each part has done so far.
          </span>
        </div>
      </div>
      <div className="card-body pt-2">
        <div className="row g-5">
          <Card
            title="Bid strategies"
            hint="Keeps each campaign near your target ACoS, within your bid floor and ceiling."
            status={data.strategies.active > 0 ? "ACTIVE" : mode === "off" ? null : "STAGED"}
            result={
              data.strategies.active > 0
                ? `${data.strategies.active} strateg${data.strategies.active === 1 ? "y" : "ies"} live`
                : mode === "off" ? "—" : "Apply a plan to start"
            }
            // View goes to the page the rules live on; Add opens the dialog here. Sending
            // someone to another page to answer three questions, and leaving them there, is
            // not setting something up.
            onView={() => navigate("/automation/ai-strategies")}
            onAdd={onAddBid}
            addLabel={configured ? "Change targets" : "Add a rule with our AI"}
          />

          <Card
            title="Keyword harvesting"
            hint="Promotes search terms that are already converting, and negates ones burning clicks without a sale."
            status={h?.status ?? null}
            result={harvestResult}
            onView={() => navigate("/keyword-management/keyword-harvesting/automation")}
            onAdd={onAddHarvest}
            addLabel={h ? "Change settings" : "Set it up"}
            disabled={!harvestOn}
            disabledNote="Switched off in your Autopilot settings."
          />

          <Card
            title="Stock rules"
            hint="Pauses ads for products about to run out, and brings them back when restocked."
            status={stockRule?.status ?? null}
            result={
              stockRule
                ? stockRule.status === "ACTIVE" ? "Watching your stock" : "Not started"
                : "None yet"
            }
            onView={() => navigate("/automation/stock-rules")}
            onAdd={onAddStock}
            addLabel={stockRule ? "Add another" : "Set it up"}
          />
        </div>
      </div>
    </div>
  );
};

export default AutomationStatus;
