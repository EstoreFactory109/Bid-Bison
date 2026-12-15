import { Spin, Tag, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import { httpClient } from "../../../../../core/api/httpClient";
import HarvestingSetupModal from "./harvesting-setup-modal";
import AutomationNote from "../../../../../component/automation-note";

/**
 * The automatic half of this page.
 *
 * The other three tabs are manual: a seller reads search terms and decides. Autopilot can
 * do the same job on a schedule, and until this tab existed the only sign of that was a
 * rule buried in the rule list with a name they did not choose. Someone who switched
 * harvesting on during setup had no way to tell, from the page the work happens on, whether
 * anything was happening.
 *
 * It states the thresholds in force rather than just "on", because those numbers are the
 * whole behaviour: 10 clicks promotes far more aggressively than 30, and a seller comparing
 * this against what they would have done by hand needs to see them.
 */
/**
 * Keywords added and negatives added, apart. `autopilot/automation` sends `harvested` and
 * `blocked`; `applied` is their sum (all an older server sends, then the split is unknown).
 * "Keywords added" used to show `applied`, so blocked search terms were counted as keywords.
 */
export function harvestCounts(rule: any): { added: number; blocked: number | null; applied: number } {
  const applied = Number(rule?.applied ?? 0);
  if (rule?.harvested == null) return { added: applied, blocked: null, applied };
  return { added: Number(rule.harvested) || 0, blocked: Number(rule?.blocked ?? 0) || 0, applied };
}

/**
 * Whether to offer "Let AI do it". Not while the AI already runs harvesting here: Autopilot on
 * with a harvesting rule (live or waiting for its plan). The offer is for a seller whose
 * thresholds are saved but whom Autopilot does not run.
 */
export function showAutomationOffer(mode: string | null | undefined, rule: any): boolean {
  return (mode ?? "off") === "off" && rule?.status !== "ACTIVE";
}

const HarvestingAutomation = ({ marketplaceId }: { marketplaceId: string | null }) => {
  const navigate = useNavigate();
  const [settings, setSettings] = useState<any>(null);
  const [summary, setSummary] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [setupOpen, setSetupOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);
  // True only once a real fetch has returned — NOT when loading merely stopped. See below.
  const [settingsLoaded, setSettingsLoaded] = useState(false);

  useEffect(() => {
    // The parent resolves its marketplace asynchronously, so this component's first render
    // always gets null. Returning early here is right; what was wrong was letting that count
    // as "finished loading" for the dialog below.
    if (!marketplaceId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    Promise.all([
      httpClient.get<any>("autopilot/settings", { marketplace_id: marketplaceId }, true).catch(() => null),
      httpClient.get<any>("autopilot/automation", { marketplace_id: marketplaceId }, true).catch(() => null),
    ]).then(([s, a]) => {
      if (cancelled) return;
      setSettings((s?.data as any)?.data ?? null);
      setSummary((a?.data as any)?.data ?? null);
      setLoading(false);
      setSettingsLoaded(true);
    });
    return () => { cancelled = true; };
  }, [marketplaceId, reloadKey]);

  /**
   * Opened straight from the Autopilot page's card, which links here with ?setup=1.
   *
   * Gated on `settingsLoaded`, not on `loading`. The two are not the same thing, and the
   * difference was a visible bug: on the first render the parent has not resolved its
   * marketplace yet, so the fetch above returns early and sets `loading` false without
   * having fetched anything. The dialog therefore opened against `settings = null`, decided
   * the account had no Autopilot configured, and asked for the target ACoS and bid range
   * from a seller who had already set them — and then, when the real settings landed a
   * moment later, re-initialised itself into a different, shorter form under their hands.
   *
   * The flag is stripped once the dialog is actually opened, so a refresh does not reopen a
   * dialog the seller has just closed, and an early return cannot consume it.
   */
  useEffect(() => {
    if (!settingsLoaded) return;
    const params = new URLSearchParams(window.location.search);
    if (params.get('setup') !== '1') return;
    params.delete('setup');
    const qs = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''));
    setSetupOpen(true);
  }, [settingsLoaded]);

  if (loading) return <div className="text-center py-10"><Spin /></div>;

  const mode = settings?.mode ?? "off";
  const rule = summary?.harvest ?? null;
  const harvestWanted = settings?.harvesting_enabled !== false;
  const negateOn = settings?.negation_enabled !== false;

  /**
   * Whether this tab has anything to show.
   *
   * It used to require `mode !== "off"`, which hid a seller's own settings from them. Someone
   * who filled the thresholds in and then left Autopilot switched off — or switched it off
   * afterwards — came back here and was told "automatic harvesting is off" with an empty
   * setup button, as though nothing had been saved. Worse, an account that HAD a harvesting
   * rule running saw the same screen.
   *
   * A rule that exists, or thresholds that were saved, are shown. Whether the planner is
   * currently switched on is a separate fact, said separately below.
   */
  const configured = Boolean(settings?.harvest_min_clicks || settings?.harvest_max_acos_multiple);
  const hasSomething = Boolean(rule) || (harvestWanted && configured);
  const autopilotOff = mode === "off";

  // Nothing set up and nothing running. Not a failure state, and not dressed as one.
  if (!hasSomething || !harvestWanted) {
    return (
      <div className="card">
        <div className="card-body">
          <h3 className="fw-bold mb-2">
            {harvestWanted ? "Automatic harvesting is not set up yet" : "Automatic harvesting is switched off"}
          </h3>
          <p className="text-muted fs-7 mb-5" style={{ maxWidth: 640 }}>
            Autopilot can promote search terms that are already converting into proper
            keywords, and negate the ones burning clicks without a sale, on a schedule,
            without you reading the tables on the other tabs. You stay in control of the
            thresholds, and you can switch it off again at any time.
          </p>
          <button className="btn btn-primary" onClick={() => setSetupOpen(true)}>
            Set it up
          </button>
          <AutomationNote target="harvesting" what="keyword harvesting" className="mt-6" />
        </div>
        <HarvestingSetupModal
          open={setupOpen}
          onClose={() => setSetupOpen(false)}
          onSaved={() => setReloadKey((k) => k + 1)}
          marketplaceId={marketplaceId}
          settings={settings}
        />
      </div>
    );
  }

  const live = rule?.status === "ACTIVE";
  const { added, blocked, applied } = harvestCounts(rule);
  const previewed = Number(rule?.previewed ?? 0);

  return (
    <div className="card">
      <div className="card-header align-items-center">
        <div className="card-title flex-column">
          <h3 className="fw-bold mb-1">Automatic harvesting</h3>
          <span className="text-muted fs-8">
            What Autopilot does on this marketplace without being asked.
          </span>
        </div>
        <div className="card-toolbar">
          {live ? (
            <Tag color="success" className="m-0">Running</Tag>
          ) : rule ? (
            <Tooltip title="The rule is written but not live yet, apply the plan it came from on the Autopilot page.">
              <Tag color="warning" className="m-0">Ready, not started</Tag>
            </Tooltip>
          ) : (
            <Tooltip title="Harvesting needs search-term data to work from, so the rule is created with your first weekly plan.">
              <Tag className="m-0">Starts with your first plan</Tag>
            </Tooltip>
          )}
        </div>
      </div>

      <div className="card-body pt-2">
        {autopilotOff && (
          // The settings are real and saved; what is missing is the planner that acts on
          // them. Showing the thresholds with no word about that reads as "this is running".
          <div className="alert alert-warning d-flex flex-column py-3 px-4 fs-8 mb-5">
            <span className="fw-bold">Your settings are saved, but Autopilot is switched off.</span>
            <span>
              Harvesting runs as part of Autopilot's weekly plan, so nothing happens until it
              is switched on, on the Autopilot page.
            </span>
          </div>
        )}

        <div className="row g-5 mb-6">
          <div className="col-md-3">
            <div className="text-muted fs-8">Keywords added</div>
            <div className="fs-2 fw-bold">{added.toLocaleString()}</div>
            {previewed > 0 && applied === 0 && (
              <div className="text-muted fs-8 mt-1">{previewed.toLocaleString()} previewed, none applied yet</div>
            )}
          </div>
          <div className="col-md-3">
            <div className="text-muted fs-8">Negatives added</div>
            <div className="fs-2 fw-bold">{blocked == null ? "-" : blocked.toLocaleString()}</div>
            {blocked != null && blocked > 0 && (
              <button
                type="button"
                className="btn btn-link p-0 fs-8"
                onClick={() => navigate("/keyword-management/keyword-harvesting/manage-negatives?added_by=autopilot")}
              >
                See them
              </button>
            )}
          </div>
          <div className="col-md-3">
            <div className="text-muted fs-8">Last run</div>
            <div className="fs-5 fw-bold">
              {rule?.lastRun ? dayjs(rule.lastRun * 1000).format("MMM DD, YYYY") : "-"}
            </div>
            <div className="text-muted fs-8 mt-1">Runs daily, early morning</div>
          </div>
          <div className="col-md-3">
            <div className="text-muted fs-8">Marketplace</div>
            <div className="fs-5 fw-bold">{settings?.bid_currency ?? marketplaceId}</div>
          </div>
        </div>

        <div className="separator separator-dashed mb-5" />

        <div className="row g-5">
          <div className="col-md-6">
            <div className="fw-bold fs-7 mb-2">Promoting a search term when</div>
            <ul className="text-muted fs-7 mb-0 ps-4">
              <li>it has at least <strong>{settings?.harvest_min_clicks ?? 10} clicks</strong></li>
              <li>it has produced <strong>at least one sale</strong></li>
              <li>
                its ACoS is under{" "}
                <strong>
                  {Math.round((settings?.target_acos ?? 0) * (settings?.harvest_max_acos_multiple ?? 1))}%
                </strong>{" "}
                <span className="fs-8">
                  ({settings?.harvest_max_acos_multiple ?? 1}× your {settings?.target_acos ?? "-"}% target)
                </span>
              </li>
            </ul>
          </div>
          <div className="col-md-6">
            <div className="fw-bold fs-7 mb-2">Negating a search term when</div>
            {negateOn ? (
              <ul className="text-muted fs-7 mb-0 ps-4">
                <li>it has at least <strong>{settings?.negation_min_clicks_no_sale ?? 15} clicks</strong></li>
                <li>and <strong>no sales at all</strong></li>
                <li>
                  added as{" "}
                  <strong>
                    {(settings?.negation_match_type ?? "NEGATIVE_EXACT") === "NEGATIVE_PHRASE"
                      ? "negative phrase"
                      : "negative exact"}
                  </strong>
                </li>
              </ul>
            ) : (
              <div className="text-muted fs-7">Negation is switched off.</div>
            )}
          </div>
        </div>

        {/* The offer to let the AI do it, only when it is not already doing it. */}
        {showAutomationOffer(mode, rule) && (
          <AutomationNote target="harvesting" what="keyword harvesting" className="mt-7" />
        )}

        <div className="d-flex align-items-center gap-3 mt-5">
          <button className="btn btn-sm btn-light-primary" onClick={() => setSetupOpen(true)}>
            Change these settings
          </button>
          {rule && (
            <button className="btn btn-sm btn-light" onClick={() => navigate("/automation/ai-strategies")}>
              See the rule
            </button>
          )}
        </div>
      </div>

      <HarvestingSetupModal
        open={setupOpen}
        onClose={() => setSetupOpen(false)}
        onSaved={() => setReloadKey((k) => k + 1)}
        marketplaceId={marketplaceId}
        settings={settings}
      />
    </div>
  );
};

export default HarvestingAutomation;
