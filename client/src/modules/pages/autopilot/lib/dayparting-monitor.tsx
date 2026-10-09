import { Alert, Empty, Spin, Table, Tag, Tooltip } from "antd";
import { useEffect, useState } from "react";
import dayjs from "dayjs";
import { httpClient } from "../../../../core/api/httpClient";

/**
 * Pilot monitoring for the day-parting autopilot. Two questions:
 *   1. Is the hourly feed complete?  Each day's Marketing Stream totals next to Amazon's own
 *      daily SP report. A big gap on a settled day means data is missing or duplicated.
 *   2. Did the plan help?  For the plan that went live, spend and sales per day in the hours it
 *      boosted, the hours it cut and the rest — the 14 days before vs the days since.
 */

const PRESET_LABEL: Record<string, string> = {
  none: "No day-parting", trim_off_hours: "Trim weak hours", boost_peaks: "Boost strong hours", balanced: "Balanced",
};

const DaypartingMonitor = ({ marketplaceId, currencySign }: { marketplaceId: string | null; currencySign: string }) => {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!marketplaceId) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    httpClient.get<any>("autopilot/dayparting/monitor", { marketplace_id: marketplaceId }, true).then((res: any) => {
      if (cancelled) return;
      if (res.status) setData(res.data?.data ?? null);
      else setError(res.message ?? "Could not load monitoring data.");
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [marketplaceId]);

  if (loading) return <div className="text-center py-10"><Spin /></div>;
  if (error) return <Alert type="error" showIcon message={error} />;
  if (!data) return null;

  const money = (v: number | null | undefined) => (v == null ? "—" : `${currencySign}${Number(v).toFixed(2)}`);
  const acos = (v: number | null | undefined) => (v == null ? "—" : `${Number(v).toFixed(1)}%`);

  const health: any[] = [...(data.health ?? [])].reverse();
  const settled = health.filter((r) => !r.settling && r.report && r.ams.cost > 0);
  const avgGap = settled.length
    ? settled.reduce((s, r) => s + Math.abs(r.costDiffPct ?? 0), 0) / settled.length
    : null;
  const emptyDays = health.filter((r) => !r.settling && r.ams.clicks === 0 && (r.report?.clicks ?? 0) > 0).length;

  const healthColumns = [
    {
      title: "Day", dataIndex: "date", width: 130,
      render: (v: string, r: any) => (
        <span>{dayjs(v).format("ddd DD MMM")}{r.settling && <Tooltip title="Sales keep attributing for days after a click — still moving."><Tag className="ms-2">settling</Tag></Tooltip>}</span>
      ),
    },
    { title: "Stream clicks", render: (_: unknown, r: any) => r.ams.clicks, width: 110 },
    { title: "Report clicks", render: (_: unknown, r: any) => r.report?.clicks ?? "—", width: 110 },
    { title: "Stream spend", render: (_: unknown, r: any) => money(r.ams.cost), width: 110 },
    { title: "Report spend", render: (_: unknown, r: any) => money(r.report?.cost), width: 110 },
    {
      title: <Tooltip title="Stream spend vs report spend. Within about ±5% on a settled day is healthy.">Spend gap</Tooltip>,
      dataIndex: "costDiffPct", width: 100,
      render: (v: number | null, r: any) => {
        if (v == null) return r.ams.clicks === 0 && (r.report?.clicks ?? 0) > 0 && !r.settling ? <Tag color="error">no stream data</Tag> : "—";
        const bad = !r.settling && Math.abs(v) > 10;
        return <span className={bad ? "text-danger fw-bold" : ""}>{v > 0 ? "+" : ""}{v.toFixed(1)}%</span>;
      },
    },
    { title: "Stream sales", render: (_: unknown, r: any) => money(r.ams.sales), width: 110 },
    { title: "Report sales", render: (_: unknown, r: any) => money(r.report?.sales), width: 110 },
  ];

  const plan = data.plan;
  const classRow = (label: string, key: string, b: any, a: any) => ({ key, label, before: b, after: a });

  return (
    <div>
      <div className="fw-bold fs-6 mb-1">1 · Is the hourly data complete?</div>
      <div className="text-muted fs-8 mb-3">
        Marketing Stream totals per day ({data.timezone}) next to Amazon's daily Sponsored Products report.
        {avgGap != null && <> Average spend gap on settled days: <strong>{avgGap.toFixed(1)}%</strong>.</>}
      </div>
      {emptyDays > 0 && (
        <Alert className="mb-3" type="warning" showIcon
          message={`${emptyDays} settled day(s) have report data but no stream data — the feed may have been down.`} />
      )}
      <Table size="small" rowKey="date" dataSource={health} columns={healthColumns as any}
        pagination={{ pageSize: 7, size: "small" }} scroll={{ x: "max-content" }} />

      <div className="fw-bold fs-6 mt-6 mb-1">2 · Did the plan help?</div>
      {!plan ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No day-parting plan has gone live yet." />
      ) : (
        <>
          <div className="text-muted fs-8 mb-3">
            Plan #{plan.id}, live since {dayjs(plan.appliedAt * 1000).format("DD MMM YYYY, HH:mm")}
            {plan.status !== "applied" && <> (now <strong>{plan.status}</strong>)</>}. Per-day figures, so the two
            windows compare fairly. Boosted hours should bring more sales at a similar or better ACoS; cut hours should
            cost less without losing much in sales. Give it at least a week before judging.
          </div>
          {plan.campaigns.map((c: any) => {
            const o = c.outcome;
            const rows = [
              classRow(`Boosted hours (${c.boostedHours})`, "boosted", o.before.boosted, o.after.boosted),
              classRow(`Cut hours (${c.cutHours})`, "cut", o.before.cut, o.after.cut),
              classRow("Unchanged hours", "unchanged", o.before.unchanged, o.after.unchanged),
              classRow("Whole campaign", "all", o.before.all, o.after.all),
            ];
            return (
              <div key={c.campaignId} className="border rounded p-4 mb-4">
                <div className="d-flex flex-wrap align-items-center gap-2 mb-2">
                  <span className="fw-bold">{c.campaignName}</span>
                  <Tag color="blue">{PRESET_LABEL[c.preset] ?? c.preset}</Tag>
                  <span className="text-muted fs-8">before: {o.beforeDays} days · after: {o.afterDays} days</span>
                </div>
                <Table
                  size="small" rowKey="key" pagination={false} dataSource={rows} scroll={{ x: "max-content" }}
                  columns={[
                    { title: "", dataIndex: "label", width: 170 },
                    { title: "Spend/day before", render: (_: unknown, r: any) => money(r.before.costPerDay) },
                    { title: "Spend/day after", render: (_: unknown, r: any) => money(r.after.costPerDay) },
                    { title: "Sales/day before", render: (_: unknown, r: any) => money(r.before.salesPerDay) },
                    { title: "Sales/day after", render: (_: unknown, r: any) => money(r.after.salesPerDay) },
                    { title: "ACoS before", render: (_: unknown, r: any) => acos(r.before.acos) },
                    {
                      title: "ACoS after",
                      render: (_: unknown, r: any) => {
                        const b = r.before.acos, a = r.after.acos;
                        const cls = a != null && b != null ? (a < b ? "text-success fw-bold" : a > b ? "text-danger fw-bold" : "") : "";
                        return <span className={cls}>{acos(a)}</span>;
                      },
                    },
                  ]}
                />
              </div>
            );
          })}
        </>
      )}
    </div>
  );
};

export default DaypartingMonitor;
