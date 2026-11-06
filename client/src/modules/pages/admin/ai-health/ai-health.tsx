import { useCallback, useEffect, useMemo, useState } from "react";
import { Modal, Segmented, Spin, Tooltip } from "antd";
import dayjs from "dayjs";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification, getTableLoading } from "../../../../config";
import NoData from "../../../../component/no-data";
import { Wrapper } from "../manage-user/style";

/**
 * Admin → AI Health: every account the AI manages today (an active AI strategy or Autopilot,
 * on a live plan), with what decides whether it can be trusted: report data, checks, Amazon
 * accepting the changes, the connection, empty or overlapping strategies, results. The same
 * list goes to the team by email every morning (problems only). "Measure" runs the
 * before/after comparison against keywords the AI did not touch.
 */

interface Problem { level: "error" | "warn"; text: string }

interface Row {
  user_id: number;
  name: string;
  email: string;
  marketplace_id: string;
  marketplace: string;
  data_through: string | null;
  active_strategies: number;
  autopilot_status: string | null;
  last_check_at: number | null;
  sent_7d: number;
  refused_7d: number;
  worked: number;
  flat: number;
  worse: number;
  problems: Problem[];
}

interface Report {
  generated_at: number;
  accounts: number;
  with_errors: number;
  with_warnings: number;
  rows: Row[];
}

interface Move {
  acos_before: number | null;
  acos_after: number | null;
  sales_change_pct: number | null;
  clicks_before: number;
  clicks_after: number;
}

interface Direction {
  changes: number;
  ai: Move;
  comparison: Move;
  effect: { acos_pts: number | null; sales_pts: number | null; spend_pts: number | null };
  verdict: "helped" | "mixed" | "hurt" | "no_clear_effect" | "not_enough_data";
}

interface Impact {
  window_days: number;
  data_through: string | null;
  comparison: "holdout" | "untouched" | "none";
  lowered: Direction | null;
  raised: Direction | null;
  note: string;
}

type Filter = "all" | "error" | "warn" | "ok";

const levelOf = (r: Row): Filter =>
  r.problems.some((p) => p.level === "error") ? "error" : r.problems.length ? "warn" : "ok";

const VERDICT: Record<Direction["verdict"], { label: string; className: string }> = {
  helped: { label: "Helped", className: "badge-light-success" },
  mixed: { label: "Mixed", className: "badge-light-warning" },
  hurt: { label: "Hurt", className: "badge-light-danger" },
  no_clear_effect: { label: "No clear effect", className: "badge-light-secondary" },
  not_enough_data: { label: "Not enough data", className: "badge-light-secondary" },
};

const pct = (v: number | null, signed = false) =>
  v == null ? "-" : `${signed && v > 0 ? "+" : ""}${v}%`;
const pts = (v: number | null) => (v == null ? "-" : `${v > 0 ? "+" : ""}${v} pts`);

const ImpactBlock = ({ title, d }: { title: string; d: Direction | null }) => {
  if (!d) return null;
  const v = VERDICT[d.verdict];
  return (
    <div className="mb-6">
      <div className="d-flex align-items-center gap-3 mb-3">
        <span className="fw-bolder fs-5">{title}</span>
        <span className="text-muted fs-7">{d.changes} changes</span>
        <span className={`badge ${v.className} fw-bold`}>{v.label}</span>
      </div>
      <table className="table table-row-dashed gy-2 fs-7 mb-0">
        <thead>
          <tr className="fw-bolder text-muted">
            <th></th>
            <th>ACoS before</th>
            <th>ACoS after</th>
            <th>Sales change</th>
            <th>Clicks before / after</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td className="fw-bold">Changed by AI</td>
            <td>{pct(d.ai.acos_before)}</td>
            <td>{pct(d.ai.acos_after)}</td>
            <td>{pct(d.ai.sales_change_pct, true)}</td>
            <td>{d.ai.clicks_before} / {d.ai.clicks_after}</td>
          </tr>
          <tr>
            <td className="fw-bold">Comparison</td>
            <td>{pct(d.comparison.acos_before)}</td>
            <td>{pct(d.comparison.acos_after)}</td>
            <td>{pct(d.comparison.sales_change_pct, true)}</td>
            <td>{d.comparison.clicks_before} / {d.comparison.clicks_after}</td>
          </tr>
          <tr className="fw-bolder">
            <td>Effect of the AI</td>
            <td colSpan={2}>ACoS {pts(d.effect.acos_pts)}</td>
            <td colSpan={2}>Sales {pts(d.effect.sales_pts)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );
};

const AiHealth = () => {
  const [loading, setLoading] = useState(false);
  const [report, setReport] = useState<Report | null>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [measuring, setMeasuring] = useState<Row | null>(null);
  const [impact, setImpact] = useState<Impact | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);

  const load = useCallback(async (fresh: boolean) => {
    setLoading(true);
    const response = await MakeApiCall(`admin/ai-health${fresh ? "?fresh=1" : ""}`, "get", null, true);
    setLoading(false);
    if (response?.status) setReport(((response?.data as any)?.data ?? null) as Report | null);
    else DisplayNotification("error", "Error", response?.message);
  }, []);

  useEffect(() => {
    load(false);
  }, [load]);

  const measure = async (r: Row) => {
    setMeasuring(r);
    setImpact(null);
    setImpactLoading(true);
    const response = await MakeApiCall(
      `admin/ai-health/${r.user_id}/impact?marketplace_id=${encodeURIComponent(r.marketplace_id)}`,
      "get",
      null,
      true
    );
    setImpactLoading(false);
    if (response?.status) setImpact(((response?.data as any)?.data ?? null) as Impact | null);
    else DisplayNotification("error", "Error", response?.message);
  };

  const rows = useMemo(
    () => (report?.rows ?? []).filter((r) => filter === "all" || levelOf(r) === filter),
    [report, filter]
  );
  const okCount = report ? report.rows.filter((r) => levelOf(r) === "ok").length : 0;

  return (
    <Wrapper>
      <div className="container-fluid" id="kt_content_container">
        <div className="row g-5 mb-5">
          <div className="col-12 d-flex flex-wrap gap-3 align-items-center">
            <Segmented<Filter>
              size="large"
              value={filter}
              onChange={(v) => setFilter(v)}
              options={[
                { value: "all", label: `All (${report?.rows.length ?? 0})` },
                { value: "error", label: `Needs action (${report?.with_errors ?? 0})` },
                { value: "warn", label: `Worth a look (${report?.with_warnings ?? 0})` },
                { value: "ok", label: `Fine (${okCount})` },
              ]}
            />
            <button type="button" className="btn btn-light-primary" disabled={loading} onClick={() => load(true)}>
              Refresh
            </button>
            <span className="text-muted fs-7 ms-md-auto">
              {report ? `Checked ${dayjs.unix(report.generated_at).format("MMM D, h:mm A")}. ` : ""}
              Accounts on a live plan with an AI strategy or Autopilot. Sent to the team every morning.
            </span>
          </div>
        </div>

        <div className="card card-xxl-stretch mb-5 mb-xl-8">
          <div className="card-body py-2">
            <div className="table-responsive">
              <table className="table align-middle table-row-dashed table-row-gray-300 gy-4 gs-4 gx-4 border-top-d">
                <thead>
                  <tr className="fw-bolder text-dark bg-white">
                    <th className="min-w-200px">Account</th>
                    <th className="min-w-100px">Data through</th>
                    <th className="min-w-125px">AI</th>
                    <th className="min-w-125px">Last check</th>
                    <th className="min-w-100px">Amazon accepted (7 days)</th>
                    <th className="min-w-125px">Results</th>
                    <th className="min-w-300px">Problems</th>
                    <th className="min-w-100px text-center">Impact</th>
                  </tr>
                </thead>
                <tbody>
                  {loading && !report ? (
                    getTableLoading(8)
                  ) : rows.length > 0 ? (
                    rows.map((r) => (
                      <tr className="bg-light" key={`${r.user_id}-${r.marketplace_id}`}>
                        <td>
                          <div className="d-flex flex-column">
                            <span className="text-gray-900 fw-bolder">{r.name || "-"}</span>
                            <span style={{ fontSize: "11px" }}>#{r.user_id} · {r.marketplace}</span>
                          </div>
                        </td>
                        <td>{r.data_through ?? "-"}</td>
                        <td>
                          <div className="d-flex flex-column fs-7">
                            <span>{r.active_strategies} strateg{r.active_strategies === 1 ? "y" : "ies"}</span>
                            {r.autopilot_status ? <span className="text-muted">Autopilot: {r.autopilot_status}</span> : null}
                          </div>
                        </td>
                        <td>{r.last_check_at ? dayjs.unix(r.last_check_at).format("MMM D, h:mm A") : "-"}</td>
                        <td>
                          {r.sent_7d ? `${r.sent_7d - r.refused_7d} of ${r.sent_7d}` : "-"}
                        </td>
                        <td>
                          <Tooltip title="Earlier AI changes judged: worked / no real change / made it worse">
                            <span className="fs-7">
                              <span className="text-success fw-bold">{r.worked}</span> /{" "}
                              <span className="text-muted">{r.flat}</span> /{" "}
                              <span className="text-danger fw-bold">{r.worse}</span>
                            </span>
                          </Tooltip>
                        </td>
                        <td>
                          {r.problems.length ? (
                            r.problems.map((p, i) => (
                              <div key={i} className={`fs-7 ${p.level === "error" ? "text-danger" : "text-warning"}`}>
                                {p.level === "error" ? "●" : "○"} {p.text}
                              </div>
                            ))
                          ) : (
                            <span className="badge badge-light-success fw-bold">Fine</span>
                          )}
                        </td>
                        <td className="text-center">
                          <button type="button" className="btn btn-sm btn-light-primary" onClick={() => measure(r)}>
                            Measure
                          </button>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={8}>
                        <NoData type="new" />
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      </div>

      <Modal
        open={!!measuring}
        onCancel={() => setMeasuring(null)}
        footer={null}
        width={760}
        title={measuring ? `What the AI's bid changes did: ${measuring.name} (${measuring.marketplace})` : ""}
      >
        {impactLoading ? (
          <div className="text-center py-10"><Spin /></div>
        ) : impact ? (
          <div>
            <p className="text-muted fs-7">
              Each change measured over {impact.window_days} full days before and after it
              {impact.data_through ? `, data through ${impact.data_through}` : ""}.{" "}
              {impact.comparison === "holdout"
                ? "Comparison: the random comparison group (exact)."
                : impact.comparison === "untouched"
                  ? "Comparison: keywords the AI did not change (weaker, until the comparison group has enough clicks)."
                  : ""}
            </p>
            {!impact.lowered && !impact.raised ? (
              <p>No AI bid change has {impact.window_days} full days of results yet.</p>
            ) : (
              <>
                <ImpactBlock title="Bids lowered" d={impact.lowered} />
                <ImpactBlock title="Bids raised" d={impact.raised} />
              </>
            )}
            <p className="text-muted fs-8 mb-0">{impact.note}</p>
          </div>
        ) : null}
      </Modal>
    </Wrapper>
  );
};

export default AiHealth;
