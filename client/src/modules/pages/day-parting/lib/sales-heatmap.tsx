import { Switch, Tooltip } from "antd";
import React, { useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";

/**
 * "When do sales happen" highlight for the day-parting grid. Backend:
 * GET day-parting/sales-heatmap (services/sales-heatmap.service.ts). Cells are [dow][hour],
 * dow 0 = Sunday, in the marketplace's local time, the zone the schedule runs in.
 */

export interface HeatCell {
  sales: number;
  orders: number;
  cost: number;
  clicks: number;
  ratio: number;
  level: 0 | 1 | 2 | 3;
  quiet: boolean;
}

export interface SalesHeatmap {
  cells: HeatCell[][];
  total_sales: number;
  total_orders: number;
  enough: boolean;
  peaks: Array<{ dow: number; hour: number; ratio: number }>;
  source: "ads" | "orders_products" | "orders_store";
  timezone: string;
  currency: string;
  days: number;
  start_date: string;
  end_date: string;
  products: number;
}

/** Grid column key → dow index of the heatmap. */
export const DOW_OF: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const DAY_NAME = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const HEAT = ["transparent", "rgba(59,130,246,0.12)", "rgba(59,130,246,0.26)", "rgba(59,130,246,0.42)"];

const hourLabel = (h: number): string => (h === 0 ? "12am" : h < 12 ? `${h}am` : h === 12 ? "12pm" : `${h - 12}pm`);

const money = (cur: string, v: number): string =>
  `${cur}${v.toLocaleString(undefined, { maximumFractionDigits: v >= 100 ? 0 : 2 })}`;

const SOURCE_TEXT: Record<SalesHeatmap["source"], string> = {
  ads: "ad sales of the selected campaigns",
  orders_products: "orders of the products these campaigns advertise",
  orders_store: "all orders in this marketplace",
};

export function useSalesHeatmap(marketplaceId: string | undefined, campaignIds: string[], enabled: boolean) {
  const [heatmap, setHeatmap] = useState<SalesHeatmap | null>(null);
  const [loading, setLoading] = useState(false);
  const key = [...campaignIds].sort().join(",");

  useEffect(() => {
    if (!enabled || !marketplaceId || marketplaceId === "ALL") {
      setHeatmap(null);
      return;
    }
    let cancelled = false;
    // Campaign picks arrive one click at a time: wait for the selection to settle.
    const t = setTimeout(async () => {
      setLoading(true);
      const response = await MakeApiCall(
        `day-parting/sales-heatmap?marketplace_id=${encodeURIComponent(marketplaceId)}${key ? `&campaign_ids=${key}` : ""}`,
        "get",
        null,
        true
      );
      if (cancelled) return;
      setLoading(false);
      setHeatmap(response?.status ? (((response?.data as any)?.data ?? null) as SalesHeatmap | null) : null);
    }, 400);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [marketplaceId, key, enabled]);

  return { heatmap, loading };
}

/** The cell's background tint and border; nothing when the highlight is off or thin. */
export function heatCellStyle(cell: HeatCell | undefined): React.CSSProperties {
  if (!cell || !cell.level) return {};
  return {
    background: HEAT[cell.level],
    ...(cell.level === 3 ? { boxShadow: "inset 0 0 0 2px rgba(59,130,246,0.85)" } : {}),
  };
}

export function heatTooltip(map: SalesHeatmap, dow: number, hour: number): React.ReactNode {
  const c = map.cells?.[dow]?.[hour];
  if (!c) return null;
  const weeks = Math.max(1, map.days / 7);
  const label =
    c.level === 3 ? "Peak sales hour" :
    c.level === 2 ? "Busy sales hour" :
    c.level === 1 ? "Above average" :
    c.quiet ? "Quiet hour" : "Around average";
  return (
    <div style={{ fontSize: 12, lineHeight: 1.6 }}>
      <div style={{ fontWeight: 700 }}>{DAY_NAME[dow]} {hourLabel(hour)}: {label}</div>
      <div>{money(map.currency, c.sales)} sales, {c.orders} orders in {map.days} days</div>
      <div>About {money(map.currency, c.sales / weeks)} a week in this hour</div>
      {map.source === "ads" && c.cost > 0 ? (
        <div>Ad spend {money(map.currency, c.cost)}, ACoS {c.sales > 0 ? `${Math.round((c.cost / c.sales) * 100)}%` : "no sales"}</div>
      ) : null}
      <div style={{ opacity: 0.8 }}>{c.ratio ? `${c.ratio}x the average hour` : ""}</div>
    </div>
  );
}

/** Wraps a grid cell with the tooltip; returns the cell untouched when there is nothing to say. */
export function HeatCellWrap({
  map, day, hour, children,
}: { map: SalesHeatmap | null; day: string; hour: number; children: React.ReactNode }) {
  if (!map?.enough) return <>{children}</>;
  return (
    <Tooltip title={heatTooltip(map, DOW_OF[day], hour)} mouseEnterDelay={0.25}>
      <div>{children}</div>
    </Tooltip>
  );
}

export function SalesHeatLegend({
  map, loading, show, onToggle,
}: { map: SalesHeatmap | null; loading: boolean; show: boolean; onToggle: (v: boolean) => void }) {
  const peaks = map?.enough
    ? map.peaks.slice(0, 3).map((p) => `${DAY_NAME[p.dow].slice(0, 3)} ${hourLabel(p.hour)}`).join(", ")
    : "";
  return (
    <div
      style={{
        display: "flex", flexWrap: "wrap", alignItems: "center", gap: 12,
        padding: "8px 14px", marginBottom: 10, borderRadius: 6, fontSize: 12,
        border: "1px solid rgba(59,130,246,0.25)", background: "rgba(59,130,246,0.05)",
        color: "var(--color-text-secondary)",
      }}
    >
      <span style={{ display: "inline-flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
        <Switch size="small" checked={show} onChange={onToggle} />
        Highlight busy sales hours
      </span>
      {show ? (
        loading && !map ? (
          <span>Loading sales by hour...</span>
        ) : !map ? null : !map.enough ? (
          <span>Not enough orders in the last {map.days} days to show a pattern ({map.total_orders} orders).</span>
        ) : (
          <>
            <span style={{ display: "inline-flex", alignItems: "center", gap: 4 }}>
              {[1, 2, 3].map((l) => (
                <span
                  key={l}
                  style={{
                    width: 14, height: 14, borderRadius: 3, display: "inline-block", background: HEAT[l],
                    boxShadow: l === 3 ? "inset 0 0 0 2px rgba(59,130,246,0.85)" : "inset 0 0 0 1px rgba(59,130,246,0.3)",
                  }}
                />
              ))}
              <span style={{ marginLeft: 4 }}>more sales</span>
            </span>
            {peaks ? <span>Best hours: <strong>{peaks}</strong></span> : null}
            <span style={{ opacity: 0.85 }}>
              From {SOURCE_TEXT[map.source]}, {map.start_date} to {map.end_date}, {map.timezone} time.
            </span>
          </>
        )
      ) : null}
    </div>
  );
}
