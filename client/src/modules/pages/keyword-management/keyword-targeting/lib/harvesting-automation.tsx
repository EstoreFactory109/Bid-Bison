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
  const on = mode !== "off" && settings?.harvesting_enabled !== false;
  const negateOn = mode !== "off" && settings?.negation_enabled !== false;
  const rule = summary?.harvest ?? null;

  // Off is not a failure state and should not be dressed as one — it is a setting, with one
  // obvious thing to do about it.
  if (!on) {
    return (
      <div className="card">
        <div className="card-body">
          <h3 className="fw-bold mb-2">Automatic harvesting is off</h3>
          <p className="text-muted fs-7 mb-5" style={{ maxWidth: 640 }}>
            Autopilot can promote search terms that are already converting into proper
            keywords, and negate the ones burning clicks without a sale — on a schedule,
            without you reading the tables on the other tabs. You stay in control of the
            thresholds, and you can switch it off again at any time.
          </p>
          <button className="btn btn-primary" onClick={() => setSetupOpen(true)}>
            Set it up
          </button>
          <AutomationNote className="mt-6" />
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
  const applied = Number(rule?.applied ?? 0);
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
            <Tooltip title="The rule is written but not live yet — apply the plan it came from on the Autopilot page.">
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
        <div className="row g-5 mb-6">
          <div className="col-md-4">
            <div className="text-muted fs-8">Keywords added</div>
            <div className="fs-2 fw-bold">{applied.toLocaleString()}</div>
            {previewed > 0 && applied === 0 && (
              <div className="text-muted fs-8 mt-1">{previewed.toLocaleString()} previewed, none applied yet</div>
            )}
          </div>
          <div className="col-md-4">
            <div className="text-muted fs-8">Last run</div>
            <div className="fs-5 fw-bold">
              {rule?.lastRun ? dayjs(rule.lastRun * 1000).format("MMM DD, YYYY") : "—"}
            </div>
            <div className="text-muted fs-8 mt-1">Runs daily, early morning</div>
          </div>
          <div className="col-md-4">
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
                  ({settings?.harvest_max_acos_multiple ?? 1}× your {settings?.target_acos ?? "—"}% target)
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

        <AutomationNote className="mt-7" />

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
