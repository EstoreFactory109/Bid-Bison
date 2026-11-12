import { Button, Collapse, Empty, Modal, Spin, Statistic, Tabs, Tag, Tooltip } from "antd";
import { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import { httpClient } from "../../../../core/api/httpClient";
import { SHOW_DAYPARTING } from "./flags";
import { DisplayNotification } from "../../../../config";

/**
 * "Here is what changed, and what it got you."
 *
 * The Autopilot page used to end at a plan list — a row per plan, with a status. That shows
 * the tool ran. It does not show the tool WORKED, which is the question a seller asks at
 * renewal, and the one the plan list could never answer because a plan is an intention and
 * the logs are the outcome.
 *
 * Three layers, in the order someone reads them:
 *
 *   1. Did it help?  Advertising before automation started against the same span after.
 *   2. What did it do?  A week at a time, one line per rule, expandable.
 *   3. Can I take it back?  Details, and Undo.
 *
 * WEEK-BY-WEEK, NOT A FEED. A log tells you a bid moved; it cannot tell you whether a month
 * went well. The server rolls each week into a stored summary, which also means the history
 * survives the sixty-day log purge — a seller six months in still sees every week, even
 * though the rows behind the oldest ones are long gone.
 */

type Feature = "bid" | "dayparting" | "harvesting" | "stock";

const ALL_TABS: Array<{ key: Feature; label: string; blurb: string }> = [
  { key: "bid",        label: "Bid strategies",   blurb: "Bids and budgets moved to hold your target ACoS." },
  { key: "dayparting", label: "Day parting",      blurb: "Bids raised and lowered by time of day." },
  { key: "harvesting", label: "Keyword harvesting", blurb: "Search terms promoted to keywords, and wasteful ones negated." },
  { key: "stock",      label: "Stock rules",      blurb: "Ads paused before a product runs out, and brought back after." },
];

// Day parting is filtered out rather than deleted: the server keeps summarising it the whole
// time, so switching it on later shows a full history instead of one that starts the day
// someone flipped a flag. See lib/flags.ts.
const TABS = ALL_TABS.filter((t) => t.key !== "dayparting" || SHOW_DAYPARTING);

/** Where "Details" goes for each tab — that feature's own page, where its logs live. */
const DETAIL_ROUTE: Record<Feature, string> = {
  bid:        "/automation/ai-strategies",
  dayparting: "/automation/day-parting",
  harvesting: "/keyword-management/keyword-harvesting/automation",
  stock:      "/automation/stock-rules",
};

interface SummaryRow {
  id: number;
  feature: Feature;
  week_start: string;
  scope_id: number;
  scope_name: string | null;
  changes_applied: number;
  changes_failed: number;
  entities_touched: number;
  bid_increases: number;
  bid_decreases: number;
  avg_bid_change_pct: number | null;
  budget_changes: number;
  keywords_added: number;
  keywords_negated: number;
  entities_paused: number;
  entities_enabled: number;
  undone_at: number | null;
  undone_entities: number;
}

interface WeekBlock {
  week_start: string;
  week_end: string;
  rows: SummaryRow[];
}

/** Day month year throughout — a numeric date is read two different ways in two markets. */
const fmtWeek = (w: WeekBlock): string =>
  `${dayjs(w.week_start).format("DD MMM")} – ${dayjs(w.week_end).format("DD MMM YYYY")}`;

const n = (v: number | null | undefined): string => Number(v ?? 0).toLocaleString();

// ── the before/after block ───────────────────────────────────────────────────

/**
 * Advertising before automation started, against the same number of days after.
 *
 * Equal windows on both sides, and the caveat is stated rather than buried: a quarter that
 * contained Prime Day will look like a triumph whatever the tool did, and a seller who later
 * works that out stops believing the honest numbers too.
 */
const PerformanceBlock = ({ marketplaceId }: { marketplaceId: string | null }) => {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!marketplaceId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    setFailed(false);
    httpClient
      .get<any>("autopilot/history/performance", { marketplace_id: marketplaceId }, true)
      .then((res: any) => {
        if (cancelled) return;
        setData(res?.status ? (res?.data?.data ?? null) : null);
        setFailed(!res?.status);
      })
      .catch(() => { /* the history below still works */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [marketplaceId]);

  if (loading) return <div className="text-center py-6"><Spin /></div>;
  if (failed) return <div className="text-muted fs-7 py-3">Could not load the before and after comparison. Please reload the page.</div>;
  if (!data) return null;

  if (!data.available) {
    // Replaced by the real before/after numbers as soon as two things are true: automation
    // has changed something (which puts a week in the history below), and enough days have
    // passed on both sides of the day it started. Saying which of the two is outstanding is
    // the difference between "wait" and "something is wrong".
    return (
      <div className="alert alert-light-primary py-4 px-4 fs-7 mb-0">
        <div>{data.reason ?? "Not enough data yet to compare."}</div>
        {data.automation_started_on && (
          <div className="text-muted fs-8 mt-2">
            First change: {dayjs(data.automation_started_on).format("MMM D, YYYY")}.
            {data.available_on && (
              <> This comparison appears on {dayjs(data.available_on).format("MMM D, YYYY")}.</>
            )}
          </div>
        )}
      </div>
    );
  }

  // Lower ACoS and lower spend are improvements; higher sales and ROAS are. Colouring them
  // all the same way would paint a 20% spend cut red.
  const tone = (v: number | null, lowerIsBetter: boolean): string => {
    if (v == null) return "text-muted";
    const good = lowerIsBetter ? v < 0 : v > 0;
    return good ? "text-success" : "text-danger";
  };
  const pct = (v: number | null): string => (v == null ? "-" : `${v > 0 ? "+" : ""}${v}%`);

  const cards = [
    { title: "ACoS",  before: data.before.acos == null ? "-" : `${data.before.acos}%`, after: data.after.acos == null ? "-" : `${data.after.acos}%`, change: data.change.acos, lowerIsBetter: true },
    { title: "Sales", before: n(data.before.sales), after: n(data.after.sales), change: data.change.sales, lowerIsBetter: false },
    { title: "Spend", before: n(data.before.spend), after: n(data.after.spend), change: data.change.spend, lowerIsBetter: true },
    { title: "ROAS",  before: data.before.roas ?? "-", after: data.after.roas ?? "-", change: data.change.roas, lowerIsBetter: false },
  ];

  return (
    <div>
      <div className="row g-4 mb-4">
        {cards.map((c) => (
          <div className="col-6 col-lg-3" key={c.title}>
            <div className="border border-dashed rounded p-4 h-100">
              <div className="text-muted fs-8 text-uppercase">{c.title}</div>
              <div className="d-flex align-items-baseline gap-2 mt-2">
                <span className="text-muted fs-6" style={{ textDecoration: "line-through" }}>{c.before}</span>
                <span className="fs-2 fw-bold">{c.after}</span>
              </div>
              <div className={`fs-7 fw-semibold mt-1 ${tone(c.change, c.lowerIsBetter)}`}>{pct(c.change)}</div>
            </div>
          </div>
        ))}
      </div>
      <div className="text-muted fs-8">
        The {data.days_compared} days before automation started on{" "}
        <strong>{dayjs(data.automation_started_on).format("MMM D, YYYY")}</strong>, against the{" "}
        {data.days_compared} days since.{" "}
        <Tooltip title="Seasonality, price changes, stock and competitors all move these numbers too. This is what happened, not proof of why.">
          <span className="text-decoration-underline" style={{ cursor: "help" }}>
            Other things moved these numbers as well.
          </span>
        </Tooltip>
      </div>
    </div>
  );
};

// ── one rule's week ──────────────────────────────────────────────────────────

const RuleSummary = ({
  row,
  feature,
  marketplaceId,
  onUndone,
  daypartingStopsSchedule,
  undoUnavailable,
}: {
  row: SummaryRow;
  feature: Feature;
  marketplaceId: string | null;
  onUndone: () => void;
  daypartingStopsSchedule: boolean;
  /** Set when this tab's changes are not value restores — see the server's UNDO_SUPPORTED. */
  undoUnavailable: string | null;
}) => {
  const navigate = useNavigate();
  const [preview, setPreview] = useState<any>(null);
  const [opening, setOpening] = useState(false);
  const [undoing, setUndoing] = useState(false);

  const openUndo = async () => {
    setOpening(true);
    const res = await httpClient.get<any>(`autopilot/history/${row.id}/undo-preview`, undefined, true);
    setOpening(false);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message ?? "Could not work out what to undo.");
      return;
    }
    setPreview((res.data as any)?.data ?? null);
  };

  const confirmUndo = async () => {
    if (!marketplaceId) return;
    setUndoing(true);
    const res = await httpClient.post<any>(
      `autopilot/history/${row.id}/undo`,
      { marketplace_id: marketplaceId, seen_week: row.week_start },
      true,
    );
    setUndoing(false);
    if (!res.status) {
      DisplayNotification("error", "Error", (res as any)?.message ?? "The undo did not complete.");
      return;
    }
    DisplayNotification("success", "Undone", (res as any)?.message ?? "Values restored.");
    setPreview(null);
    onUndone();
  };

  /**
   * Opens this rule's own log view on the page it belongs to.
   *
   * The week is carried through so the logs land on the same seven days the summary line
   * describes — arriving at an unfiltered log list and being left to find the week by hand
   * is the thing this link exists to avoid.
   */
  const openDetails = () => {
    const q = new URLSearchParams({
      rule: String(row.scope_id),
      start: row.week_start,
      logs: "1",
    });
    navigate(`${DETAIL_ROUTE[feature]}?${q.toString()}`);
  };

  const bits: string[] = [];
  if (row.bid_increases) bits.push(`${n(row.bid_increases)} raised`);
  if (row.bid_decreases) bits.push(`${n(row.bid_decreases)} lowered`);
  if (row.budget_changes) bits.push(`${n(row.budget_changes)} budget change${row.budget_changes === 1 ? "" : "s"}`);
  if (row.keywords_added) bits.push(`${n(row.keywords_added)} keyword${row.keywords_added === 1 ? "" : "s"} added`);
  if (row.keywords_negated) bits.push(`${n(row.keywords_negated)} negated`);
  if (row.entities_paused) bits.push(`${n(row.entities_paused)} paused`);
  if (row.entities_enabled) bits.push(`${n(row.entities_enabled)} re-enabled`);

  return (
    <div className="border border-dashed rounded p-4 mb-3">
      <div className="d-flex align-items-start justify-content-between gap-4 flex-wrap">
        <div style={{ minWidth: 0 }}>
          <div className="fw-bold fs-7">
            {row.scope_name || (row.scope_id ? `Rule #${row.scope_id}` : "Unattributed changes")}
            {row.undone_at && (
              <Tag color="default" className="ms-2">
                Undone {dayjs(row.undone_at * 1000).format("MMM D")}
              </Tag>
            )}
          </div>
          <div className="text-muted fs-8 mt-1">
            {bits.length ? bits.join(" · ") : "No changes this week"}
            {row.changes_failed > 0 && (
              <span className="text-warning"> · {n(row.changes_failed)} Amazon rejected</span>
            )}
          </div>
        </div>

        <div className="d-flex align-items-center gap-3 flex-shrink-0">
          <div className="text-end">
            <div className="fs-3 fw-bold lh-1">{n(row.changes_applied)}</div>
            <div className="text-muted fs-8">changes</div>
          </div>
          <div className="text-end">
            <div className="fs-3 fw-bold lh-1">{n(row.entities_touched)}</div>
            <div className="text-muted fs-8">
              {feature === "stock" ? "products" : feature === "harvesting" ? "terms" : "targets"}
            </div>
          </div>
          {row.avg_bid_change_pct != null && (
            <div className="text-end">
              <div className="fs-3 fw-bold lh-1">
                {row.avg_bid_change_pct > 0 ? "+" : ""}{Math.round(row.avg_bid_change_pct)}%
              </div>
              <div className="text-muted fs-8">avg bid</div>
            </div>
          )}
        </div>
      </div>

      <div className="d-flex gap-2 mt-4">
        <Button size="small" onClick={openDetails}>Details</Button>
        {/* Disabled with the reason rather than hidden. A tab whose Undo quietly vanishes
            reads as a missing feature; one that explains itself answers the question. */}
        <Tooltip title={undoUnavailable ?? ""}>
          <span>
            <Button
              size="small"
              danger
              loading={opening}
              disabled={
                Boolean(undoUnavailable) || Boolean(row.undone_at) || row.changes_applied === 0
              }
              onClick={openUndo}
            >
              {row.undone_at ? "Undone" : "Undo"}
            </Button>
          </span>
        </Tooltip>
      </div>

      <Modal
        open={Boolean(preview)}
        onCancel={() => setPreview(null)}
        onOk={confirmUndo}
        confirmLoading={undoing}
        okText={undoing ? "Restoring…" : `Restore ${n(preview?.restorable)} item(s)`}
        okButtonProps={{ danger: true, disabled: !preview?.restorable }}
        width={620}
        title="Put these back the way they were?"
      >
        {preview && (
          <>
            {/* The one sentence that decides whether this button does what the seller
                expects. "Undo" usually means one step back; here it means all the way
                back, and someone who assumed the former would be surprised by a bid from
                three months ago. */}
            <div className="alert alert-warning py-3 px-4 fs-8 mb-4">
              This restores the value each one had <strong>before automation first
              touched it</strong>, not last week's value. For something managed since
              {" "}{dayjs(preview.week_start).format("MMMM")}, that is the bid you set
              yourself.
            </div>

            <div className="d-flex gap-6 mb-4">
              <Statistic title="Will be restored" value={preview.restorable} />
              {preview.already_original > 0 && (
                <Statistic title="Already original" value={preview.already_original} />
              )}
              {preview.unrestorable > 0 && (
                <Statistic
                  title="No original on record"
                  value={preview.unrestorable}
                  valueStyle={{ color: "#b45309" }}
                />
              )}
            </div>

            {preview.unrestorable > 0 && (
              <div className="text-muted fs-8 mb-4">
                {n(preview.unrestorable)} were changed before we started recording original
                values, so they are left exactly as they are rather than guessed at.
              </div>
            )}

            {preview.sample?.length > 0 && (
              <div className="table-responsive mb-2">
                <table className="table table-row-dashed align-middle fs-8 mb-0">
                  <thead>
                    <tr className="text-muted fw-semibold">
                      <th>Target</th>
                      <th>Campaign</th>
                      <th className="text-end">Now</th>
                      <th className="text-end">Goes back to</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.sample.map((s: any, i: number) => (
                      <tr key={i}>
                        <td className="text-truncate" style={{ maxWidth: 180 }}>{s.label}</td>
                        <td className="text-truncate text-muted" style={{ maxWidth: 180 }}>{s.campaign_name ?? "-"}</td>
                        <td className="text-end">{s.current}</td>
                        <td className="text-end fw-bold">{s.original}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {preview.restorable > preview.sample.length && (
                  <div className="text-muted fs-8 mt-2">
                    …and {n(preview.restorable - preview.sample.length)} more.
                  </div>
                )}
              </div>
            )}

            {feature === "dayparting" && !daypartingStopsSchedule && (
              // Said plainly rather than discovered an hour later. Day-parting rewrites the
              // same bids every cycle, so restoring them without stopping the schedule lasts
              // until the next run.
              <div className="alert alert-light-warning py-3 px-4 fs-8 mb-0">
                This restores the bids but leaves the day-parting schedule running, so it will
                adjust them again on its next cycle. Pause the schedule on the Day Parting page
                if you want this to stick.
              </div>
            )}
          </>
        )}
      </Modal>
    </div>
  );
};

// ── the tab body ─────────────────────────────────────────────────────────────

const FeatureHistory = ({
  feature,
  marketplaceId,
  blurb,
}: {
  feature: Feature;
  marketplaceId: string | null;
  blurb: string;
}) => {
  const [page, setPage] = useState(1);
  const [weeks, setWeeks] = useState<WeekBlock[]>([]);
  const [totalWeeks, setTotalWeeks] = useState(0);
  const [stopsSchedule, setStopsSchedule] = useState(false);
  const [undoUnavailable, setUndoUnavailable] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => { setPage(1); }, [feature, marketplaceId]);

  useEffect(() => {
    if (!marketplaceId) { setLoading(false); return; }
    let cancelled = false;
    setLoading(true);
    httpClient
      .get<any>("autopilot/history", { marketplace_id: marketplaceId, feature, page }, true)
      .then((res: any) => {
        if (cancelled) return;
        const body = res?.data?.data ?? {};
        setWeeks(Array.isArray(body.weeks) ? body.weeks : []);
        setTotalWeeks(Number(body.total_weeks ?? 0));
        setStopsSchedule(Boolean(body.dayparting_undo_stops_schedule));
        setUndoUnavailable(body.undo_unavailable_reason ?? null);
      })
      .catch(() => { if (!cancelled) setWeeks([]); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [feature, marketplaceId, page, reloadKey]);

  if (loading) return <div className="text-center py-10"><Spin /></div>;

  if (!weeks.length) {
    return (
      <Empty
        image={Empty.PRESENTED_IMAGE_SIMPLE}
        description={
          <span className="text-muted fs-7">
            Nothing here yet. {blurb}
          </span>
        }
      />
    );
  }

  return (
    <div>
      <div className="text-muted fs-8 mb-4">{blurb}</div>

      {weeks.map((w) => (
        <Collapse
          key={w.week_start}
          // Open by default: one week is shown at a time, so collapsing the only thing on
          // screen would leave a seller looking at a header and a chevron.
          defaultActiveKey={[w.week_start]}
          items={[{
            key: w.week_start,
            label: (
              <div className="d-flex align-items-center justify-content-between gap-4 flex-wrap">
                <span className="fw-bold fs-6">{fmtWeek(w)}</span>
                <span className="text-muted fs-8">
                  {n(w.rows.reduce((a, r) => a + r.changes_applied, 0))} changes across{" "}
                  {w.rows.length} rule{w.rows.length === 1 ? "" : "s"}
                </span>
              </div>
            ),
            children: w.rows.map((r) => (
              <RuleSummary
                key={r.id}
                row={r}
                feature={feature}
                marketplaceId={marketplaceId}
                daypartingStopsSchedule={stopsSchedule}
                undoUnavailable={undoUnavailable}
                onUndone={() => setReloadKey((k) => k + 1)}
              />
            )),
          }]}
        />
      ))}

      <div className="d-flex align-items-center justify-content-center gap-3 mt-5">
        <Button size="small" disabled={page >= totalWeeks} onClick={() => setPage((p) => p + 1)}>
          ← Earlier
        </Button>
        <span className="text-muted fs-8">
          Week {page} of {totalWeeks}
        </span>
        <Button size="small" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
          Later →
        </Button>
      </div>
    </div>
  );
};

// ── the card ─────────────────────────────────────────────────────────────────

const ChangeHistory = ({
  marketplaceId,
  embedded = false,
}: {
  marketplaceId: string | null;
  /** Rendered inside another card's tab, so it supplies no card chrome of its own. */
  embedded?: boolean;
}) => {
  const [tab, setTab] = useState<Feature>("bid");

  const body = (
    <>
      <div className="mb-6">
        <h4 className="fw-bold mb-1">
          Here is what the AI changed in your account, and the result
        </h4>
        <div className="text-muted fs-8">
          What your advertising looked like before automation started, against where it is now.
        </div>
      </div>

      <PerformanceBlock marketplaceId={marketplaceId} />

      <div className="separator separator-dashed my-6" />

      <div className="fw-bold fs-5 mb-1">Look at what changed, how, and how much</div>
      <div className="text-muted fs-8 mb-4">
        One week at a time, broken down by the rule that did it. Use the arrows below to go
        further back.{" "}
        <Link to="/history" className="fw-semibold">See every single change, and undo one at a time →</Link>
      </div>

      <Tabs
        activeKey={tab}
        onChange={(k) => setTab(k as Feature)}
        items={TABS.map((t) => ({
          key: t.key,
          label: t.label,
          children: (
            <FeatureHistory feature={t.key} marketplaceId={marketplaceId} blurb={t.blurb} />
          ),
        }))}
      />
    </>
  );

  if (embedded) return body;

  return (
    <div className="card">
      <div className="card-body pt-5">{body}</div>
    </div>
  );
};

export default ChangeHistory;
