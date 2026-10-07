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
 * Each row answers the same three questions: is it set up, is it live, and has it done
 * anything. "Set up but not live" is a real and common state — in suggest mode a plan's
 * rules exist as soon as the plan is prepared and only start working when it is applied —
 * so it is shown as its own thing rather than collapsed into "off".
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
 * `minWidth: 0` on the growing column is what makes the description wrap instead of forcing
 * the row wider than the card. A flex child's default min-width is its content, so without
 * it a long sentence pushes the status column off the edge rather than breaking.
 */
const Row = ({
  title, hint, status, result, onSetUp,
}: {
  title: string; hint: string; status: string | null; result: string;
  onSetUp?: () => void;
}) => (
  <div className="d-flex align-items-start justify-content-between gap-4 py-4 border-bottom border-dashed">
    <div className="flex-grow-1" style={{ minWidth: 0 }}>
      <div className="fw-bold fs-7">{title}</div>
      <div className="text-muted fs-8 mt-1">{hint}</div>
    </div>
    <div className="text-end flex-shrink-0" style={{ width: 190 }}>
      {status === null && onSetUp ? (
        // "Not set up" is the one state with something to do about it, so it is the link
        // rather than a label the seller has to work out where to act on.
        <button
          className="btn btn-sm btn-light-primary py-1 px-3"
          onClick={onSetUp}
        >
          Set up
        </button>
      ) : (
        <StateTag status={status} />
      )}
      <div className="text-muted fs-8 mt-2" style={{ wordBreak: 'break-word' }}>{result}</div>
    </div>
  </div>
);

const AutomationStatus = ({
  marketplaceId,
  settings,
  refreshKey,
}: {
  marketplaceId: string | null;
  settings: any;
  refreshKey?: number;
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
      .then((res) => { if (!cancelled) setData((res?.data as any)?.data ?? null); })
      .catch(() => { /* the rest of the page still works */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [marketplaceId, refreshKey]);

  if (loading) return <div className="text-center py-8"><Spin /></div>;
  if (!data) return null;

  const mode = settings?.mode ?? "off";
  const harvestOn = settings?.harvesting_enabled !== false;
  const stockRule = data.stock;
  const h = data.harvest;

  const harvestResult = h
    ? h.applied > 0
      ? `${h.applied} keyword${h.applied === 1 ? "" : "s"} added${h.lastRun ? ` · ${dayjs(h.lastRun * 1000).format("MMM DD")}` : ""}`
      : h.previewed > 0
        ? `${h.previewed} previewed, none added yet`
        : "nothing yet"
    : mode === "off"
      ? "—"
      // The commonest state for a new account, and the one most likely to be read as
      // broken: harvesting needs search-term data, which arrives with the first plan.
      : "starts with your first plan";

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
      <div className="card-body pt-0">
        <Row
          title="Bid strategies"
          hint="Keeps each campaign near your target ACoS, within your bid floor and ceiling."
          status={data.strategies.active > 0 ? "ACTIVE" : mode === "off" ? null : "STAGED"}
          result={
            data.strategies.active > 0
              ? `${data.strategies.active} strateg${data.strategies.active === 1 ? "y" : "ies"} live`
              : mode === "off" ? "—" : "apply a plan to start"
          }
          // Goes to AI Strategies rather than scrolling to the card above it.
          //
          // The card above sets a target ACoS and a bid range for the WHOLE marketplace and
          // lets the planner choose a strategy per campaign. A seller who clicks "Set up"
          // next to "Bid strategies" is asking to choose one, with its own inputs, for
          // campaigns they pick — which is the AI Strategies page, and the rules it creates
          // show up in this history like any other.
          onSetUp={() => navigate('/automation/ai-strategies?setup=1')}
        />
        <Row
          title="Keyword harvesting"
          hint={
            harvestOn
              ? "Promotes search terms that are already converting, and negates ones burning clicks without a sale."
              : "Switched off in your settings above."
          }
          status={harvestOn ? (h?.status ?? null) : null}
          result={harvestOn ? harvestResult : "off"}
          onSetUp={() => navigate('/keyword-management/keyword-harvesting/automation?setup=1')}
        />
        <Row
          title="Stock rules"
          hint="Pauses ads for products about to run out, and brings them back when restocked."
          status={stockRule?.status ?? null}
          result={stockRule ? (stockRule.status === "ACTIVE" ? "watching your stock" : "not started") : "none yet"}
          onSetUp={() => navigate('/automation/stock-rules?new=1')}
        />
      </div>
    </div>
  );
};

export default AutomationStatus;
