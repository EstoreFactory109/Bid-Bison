import { Button, Popconfirm, Select, Spin } from "antd";
import React, { useContext, useEffect, useState } from "react";
import { httpClient } from "../../../core/api/httpClient";
import BetaBadge from "../../../component/beta-badge";
import { GlobalContext } from "../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
  GetMarketplaceList,
} from "../../../config";
import SetupCard from "./lib/setup-card";
import AutomationStatus from "./lib/automation-status";
import ChangeHistory from "./lib/change-history";

/**
 * Autopilot page — the switch, the state, and the record.
 *
 * Three things, in the order a seller asks them: is automation on, what is it running, and
 * what has it done for me.
 *
 * It no longer carries the bid settings or the plan list. Both are about how BIDS should be
 * managed, and both now sit on the AI Strategies page beside the strategies they produce —
 * a seller was otherwise entering a target ACoS here, finding the strategies it created
 * there, and having nothing to tell them the two were one feature.
 *
 * Deliberately NOT copied from the neighbouring pages: the inline
 * `stripe_status === "trialing" | "active" | "canceling"` check they each hand-roll skips
 * every API call and renders a blank page for agency users, whose access is governed by
 * agency_state rather than stripe_status. The server already enforces this properly
 * (403 SUBSCRIPTION_REQUIRED) and httpClient already turns that into the lockout screen,
 * so a client-side pre-gate would only add a stale-localStorage failure mode.
 */

const Autopilot = ({ embedded = false }: { embedded?: boolean }) => {
  const contextValue = useContext(GlobalContext);

  const [marketplaceList, setMarketplaceList] = useState<any[]>([]);
  const [selectedMarketplace, setSelectedMarketplace] = useState<string | null>(null);

  const [settings, setSettings] = useState<any>(null);
  const [settingsLoading, setSettingsLoading] = useState(true);

  const [pausing, setPausing] = useState(false);
  // Bumped whenever something could have changed what is running, so the status card
  // re-reads instead of showing the state from before the seller acted.
  const [statusKey, setStatusKey] = useState(0);

  // ── Data ───────────────────────────────────────────────────────────────────

  const loadSettings = async (marketplaceId: string) => {
    setSettingsLoading(true);
    const res = await httpClient.get<any>("autopilot/settings", { marketplace_id: marketplaceId }, true);
    if (res.status) {
      setSettings((res.data as any)?.data ?? null);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setSettingsLoading(false);
  };

  const bootstrap = async () => {
    const marketplace = await GetMarketplaceDropdown();
    const list = marketplace?.marketplace_list || [];
    if (!list.length) {
      setSettingsLoading(false);
      return;
    }
    const preferred = getPreferredMarketplaceId(list);
    setMarketplaceList(list);
    setSelectedMarketplace(preferred);
    await loadSettings(preferred);
  };

  useEffect(() => {
    bootstrap();
    // Re-bootstrap when an agency switches which client it is viewing. A change to the
    // selected ads account remounts the whole router, so that case needs no dep here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextValue?.data?.selected_sub_user]);

  const onMarketplaceChange = (mid: string) => {
    setSelectedMarketplace(mid);
    loadSettings(mid);
  };

  // ── Actions ────────────────────────────────────────────────────────────────

  const pauseAutopilot = async () => {
    if (!selectedMarketplace) return;
    setPausing(true);
    const res = await httpClient.post<any>(
      "autopilot/pause",
      { marketplace_id: selectedMarketplace, reason: "Paused by user" },
      true,
    );
    if (res.status) {
      DisplayNotification("success", "Autopilot paused", "No further changes will be made.");
      await loadSettings(selectedMarketplace);
      setStatusKey((k) => k + 1);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
    setPausing(false);
  };

  const resumeAutopilot = async () => {
    if (!selectedMarketplace) return;
    const res = await httpClient.post<any>("autopilot/resume", { marketplace_id: selectedMarketplace }, true);
    if (res.status) {
      DisplayNotification("success", "Autopilot resumed", "Planning will continue on the next cycle.");
      await loadSettings(selectedMarketplace);
      setStatusKey((k) => k + 1);
    } else {
      DisplayNotification("error", "Error", (res as any)?.message);
    }
  };

  // ── Render ─────────────────────────────────────────────────────────────────

  const isPaused = Boolean(settings?.paused_at);
  // Explicit allow-list rather than `mode !== "off"`: an unconfigured marketplace comes
  // back with no `mode` at all, and `undefined !== "off"` would read as switched on.
  const isOn = (settings?.mode === "suggest" || settings?.mode === "auto") && !isPaused;
  // False while Autopilot is still gated platform-wide. Without saying so, the seller
  // would switch it on, be told it is on, and watch nothing ever happen.
  const platformEnabled = settings?.platform_enabled !== false;

  const inner = (
    <div className="row gy-5 g-xl-5">
      <div className="col-xxl-12">
        <div className="card">
          <div className="card-header align-items-center">
            <div className="card-title flex-column">
              <h3 className="fw-bold mb-1" id="autopilot-setup">Autopilot<BetaBadge /></h3>
              <span className="text-muted fs-7">
                Choose how much Bid Bison may do on its own. Your targets and bid limits live with
                your strategies, on the AI Strategies page.
              </span>
            </div>
            <div className="card-toolbar gap-3">
              <Select
                style={{ minWidth: 220 }}
                value={selectedMarketplace}
                onChange={onMarketplaceChange}
                options={GetMarketplaceList(marketplaceList)}
                placeholder="Select marketplace"
              />
              {/* Never hidden behind a subscription check — a locked-out seller must still
                  be able to stop the automation. The route is un-guarded too. */}
              {isOn && (
                <Popconfirm
                  title="Pause Autopilot?"
                  description="Autopilot will stop making changes. Bids already sent to Amazon stay as they are."
                  okText="Pause"
                  onConfirm={pauseAutopilot}
                >
                  <Button danger loading={pausing}>Pause</Button>
                </Popconfirm>
              )}
              {isPaused && <Button type="primary" onClick={resumeAutopilot}>Resume</Button>}
            </div>
          </div>

          <div className="card-body">
            {!platformEnabled && (
              <div className="alert alert-info d-flex flex-column mb-6">
                <span className="fw-bold">Autopilot is not switched on for your account yet.</span>
                <span className="fs-7">
                  You can set it up now, but no plans will be produced until it is enabled. Contact
                  support if you would like early access.
                </span>
              </div>
            )}

            {isPaused && (
              <div className="alert alert-warning d-flex flex-column mb-6">
                <span className="fw-bold">Autopilot is paused.</span>
                <span className="fs-7">{settings?.paused_reason || "Paused by user."}</span>
              </div>
            )}

            {settingsLoading ? (
              <div className="text-center py-10"><Spin /></div>
            ) : (
              <SetupCard
                marketplaceId={selectedMarketplace}
                settings={settings}
                onSaved={(next: any) => {
                  setSettings(next);
                  setStatusKey((k) => k + 1);
                }}
              />
            )}
          </div>
        </div>
      </div>

      {/* Between the switch and the history on purpose: this answers "is any of what I just
          switched on actually doing anything?", which is the question the switch provokes
          and the history — being about the past — does not. */}
      <div className="col-xxl-12">
        <AutomationStatus
          marketplaceId={selectedMarketplace}
          settings={settings}
          refreshKey={statusKey}
        />
      </div>

      {/* Replaces the plan list that used to sit here.

          A plan is an intention; this is the outcome. The plan list answered "did it run",
          which no seller has ever asked — the question at renewal is "did it work", and the
          only thing that answers it is what the changes did to ACoS and sales. The plans
          themselves now live on the AI Strategies page, with the settings that produce them. */}
      <div className="col-xxl-12">
        <ChangeHistory marketplaceId={selectedMarketplace} />
      </div>
    </div>
  );

  return embedded ? inner : (
    <div className="container-fluid" id="kt_content_container">{inner}</div>
  );
};

export default Autopilot;
