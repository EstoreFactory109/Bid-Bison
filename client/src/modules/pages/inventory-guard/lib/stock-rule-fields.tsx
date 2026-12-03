import { Input, Radio, Select } from "antd";
import React from "react";
import ProductMultiSelect from "../../../../component/product-multi-select";

/**
 * The parts of a stock rule's form that the Stock Rules dialog and Autopilot's setup dialog
 * share: the "max bid by days of stock" bands, the "which products" scope, and the "when stock
 * runs low" choice. One copy, so the two screens cannot drift apart (the Autopilot setup used
 * to offer only the two day levels, and a seller could not limit its stock rule to some
 * campaigns or lower bids instead of pausing).
 */

/**
 * One "max bid by days of stock" band as typed: from (days, included), to (days, excluded;
 * empty = no end), and the limit: a max bid amount, or a % of each keyword's bid (locked when
 * the product enters the band).
 */
export type BandInput = { min: string; max: string; kind: "amount" | "pct"; bid: string };

export const DEFAULT_BANDS: BandInput[] = [
  { min: "0", max: "14", kind: "pct", bid: "50" },
  { min: "14", max: "30", kind: "pct", bid: "75" },
];

const num = (v: unknown): number | null => {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Digits and a single decimal point, or empty: anything else is ignored. */
export const onNumberChange = (setter: (v: string) => void) => (e: any) => {
  const v = e.target.value;
  if (v === "" || /^(\d*\.?\d+|\d+\.?\d*)$/.test(v)) setter(v);
};

/**
 * Why the bands cannot be saved, or null. The server checks the same (and Amazon's minimum
 * bid for the marketplace); checking here saves a round trip.
 */
export function bandsProblem(bands: BandInput[]): string | null {
  const rows: Array<{ min: number; max: number | null }> = [];
  for (const [i, b] of bands.entries()) {
    const n = i + 1;
    const min = b.min === "" ? null : num(b.min);
    const max = b.max === "" ? null : num(b.max);
    const bid = b.bid === "" ? null : num(b.bid);
    if (min === null || min < 0) return `Max bid band ${n}: enter the days of stock it starts at.`;
    if (b.max !== "" && max === null) return `Max bid band ${n}: the end must be a number.`;
    if (max !== null && max <= min) return `Max bid band ${n}: it must end above ${min} days.`;
    if (b.kind === "pct") {
      if (bid === null || bid < 1 || bid > 100) return `Max bid band ${n}: the % of the bid must be between 1 and 100.`;
    } else if (bid === null || bid <= 0) return `Max bid band ${n}: enter the max bid.`;
    rows.push({ min, max });
  }
  const sorted = [...rows].sort((a, b) => a.min - b.min);
  for (let i = 1; i < sorted.length; i++) {
    const prev = sorted[i - 1];
    if (prev.max === null || prev.max > sorted[i].min) return "Max bid bands overlap: each number of days may fall in one band only.";
  }
  return null;
}

/** The bands as the server stores them (`filtered_by.max_bid_bands`). */
export const bandsPayload = (bands: BandInput[]) =>
  bands.map((b) => ({
    min_days: Number(b.min),
    max_days: b.max === "" ? null : Number(b.max),
    ...(b.kind === "pct" ? { bid_pct: Number(b.bid) } : { max_bid: Number(b.bid) }),
  }));

/** Saved bands (server shape) as typed inputs. */
export const bandsFromSaved = (saved: any): BandInput[] =>
  (Array.isArray(saved) ? saved : []).map((b: any): BandInput => {
    const pct = b?.bid_pct != null && b?.bid_pct !== "";
    return {
      min: b?.min_days == null ? "" : String(b.min_days),
      max: b?.max_days == null ? "" : String(b.max_days),
      kind: pct ? "pct" : "amount",
      bid: pct ? String(b.bid_pct) : b?.max_bid == null ? "" : String(b.max_bid),
    };
  });

/** "What happens when stock runs low": pause the ads, or only lower the max bid. */
export function StockActionChoice({ action, onChange }: { action: "pause" | "cap"; onChange: (a: "pause" | "cap") => void }) {
  return (
    <div className="mb-5">
      <label className="fw-bolder mb-1 text-primary">When stock runs low</label>
      <Radio.Group className="d-block mt-1" value={action} onChange={(e) => onChange(e.target.value)}>
        <Radio value="pause" className="d-block mb-1">Pause the ads, and switch them back on when stock returns</Radio>
        <Radio value="cap" className="d-block">
          Only lower the max bid (the ads stay on)
          <div className="text-muted fs-8 ms-6">Set the bands below, for example 0 to 14 days at most 0.08.</div>
        </Radio>
      </Radio.Group>
    </div>
  );
}

export function StockBandsEditor({
  bands, setBands, action, pauseDays, popupContainerId,
}: {
  bands: BandInput[];
  setBands: (b: BandInput[]) => void;
  action: "pause" | "cap";
  /** The pause level as typed, to start a new band at it. */
  pauseDays: string;
  popupContainerId: string;
}) {
  return (
    <div className="mb-2">
      <label className="fw-bolder mb-1 text-primary">
        Max bid by days of stock{" "}
        <span className="text-muted fw-normal">({action === "cap" ? "required" : "optional"}, Sponsored Products)</span>
      </label>
      <div className="text-muted fs-8 mb-3">
        While a product's days of stock are in a band, every keyword and target in the ad groups
        advertising it is held at or under the band's limit, whoever sets the bid, and bids
        already above it are lowered. The limit is a max bid, or a % of each bid: the % is
        taken once, when the product enters the band, and kept until it leaves (moving to
        another % band takes it from the bid before the first cut). When stock moves out of
        every band the limit lifts (bids are not raised back). Example: 14 to 30 days 75% of
        the bid, 0 to 14 days 50%.
      </div>
      {bands.map((b, i) => {
        const update = (patch: Partial<BandInput>) => setBands(bands.map((x, j) => (j === i ? { ...x, ...patch } : x)));
        return (
          <div className="d-flex flex-wrap align-items-center gap-2 mb-2" key={i}>
            <span className="fs-7">From</span>
            <Input style={{ width: 90 }} suffix="days" value={b.min} placeholder="5"
              onChange={onNumberChange((v) => update({ min: v }))} />
            <span className="fs-7">to</span>
            <Input style={{ width: 110 }} suffix="days" value={b.max} placeholder="no end"
              onChange={onNumberChange((v) => update({ max: v }))} />
            <Select style={{ width: 150 }} value={b.kind}
              options={[{ value: "pct", label: "% of current bid" }, { value: "amount", label: "Max bid amount" }]}
              onChange={(kind) => update({ kind, bid: "" })}
              getPopupContainer={() => (document.getElementById(popupContainerId) ?? document.body) as HTMLElement} />
            <Input style={{ width: 100 }} value={b.bid} placeholder={b.kind === "pct" ? "75" : "0.13"}
              suffix={b.kind === "pct" ? "%" : undefined}
              onChange={onNumberChange((v) => update({ bid: v }))} />
            <button type="button" className="btn btn-sm btn-light-danger" onClick={() => setBands(bands.filter((_, j) => j !== i))}>
              Remove
            </button>
          </div>
        );
      })}
      {bandsProblem(bands) && <div className="text-warning fs-8 mb-2">{bandsProblem(bands)}</div>}
      {bands.length < 6 && (
        <button type="button" className="btn btn-sm btn-light-primary"
          onClick={() => setBands([...bands, { min: action === "cap" ? (bands.length ? "" : "0") : pauseDays || "", max: "", kind: "pct", bid: "" }])}>
          Add a band
        </button>
      )}
    </div>
  );
}

export function StockScopeFields({
  scope, setScope, campaignIds, setCampaignIds, asins, setAsins,
  campaignOptions, advertisedAsinList, asinListFailed, popupContainerId,
}: {
  scope: "all" | "some";
  setScope: (s: "all" | "some") => void;
  campaignIds: string[];
  setCampaignIds: (v: string[]) => void;
  asins: string[];
  setAsins: (v: string[]) => void;
  campaignOptions: Array<{ value: string; label: string }>;
  advertisedAsinList: any[];
  asinListFailed: boolean;
  popupContainerId: string;
}) {
  const popup = () => (document.getElementById(popupContainerId) ?? document.body) as HTMLElement;
  const hasAsinOptions = Array.isArray(advertisedAsinList) && advertisedAsinList.length > 0;
  return (
    <div className="row g-5">
      <div className="col-12">
        <label className="fw-bolder mb-1 text-primary">Which products</label>
        <Radio.Group className="d-block mt-1" value={scope} onChange={(e) => setScope(e.target.value)}>
          <Radio value="all" className="d-block mb-1">
            Every product in this marketplace
            <div className="text-muted fs-8 ms-6">
              Anything you advertise is watched. Nothing to keep up to date as you
              add campaigns or products.
            </div>
          </Radio>
          <Radio value="some" className="d-block">
            Only these campaigns or ASINs
            <div className="text-muted fs-8 ms-6">
              Campaigns choose <em>which products</em> are watched, once one
              runs low, all of its ads are still paused wherever they run.
            </div>
          </Radio>
        </Radio.Group>
      </div>

      {scope === "some" && (
        <>
          <div className="col-12 col-md-6">
            <label className="fw-bolder mb-1 text-gray-700">Campaigns</label>
            <Select
              mode="multiple" allowClear size="large" style={{ width: "100%" }} maxTagCount="responsive"
              placeholder="Select campaigns" optionFilterProp="label"
              options={campaignOptions} value={campaignIds} onChange={setCampaignIds}
              getPopupContainer={popup}
            />
          </div>

          <div className="col-12 col-md-6">
            <label className="fw-bolder mb-1 text-gray-700">
              ASINs <span className="text-muted fw-normal">(optional)</span>
            </label>
            <ProductMultiSelect
              products={hasAsinOptions ? advertisedAsinList : []}
              value={asins}
              onChange={setAsins}
              getPopupContainer={popup}
              emptyText={hasAsinOptions
                ? "No advertised product matches that, type it to add it anyway."
                : asinListFailed
                ? "Could not load your advertised products just now. You can still type or paste ASINs."
                : "No advertised products found for this marketplace yet, the advertising report may not have synced. You can still type or paste ASINs."}
            />
            {!hasAsinOptions && (
              <div className="text-muted fs-8 mt-1">
                {asinListFailed
                  ? "Advertised products could not be loaded, typing or pasting ASINs still works."
                  : "No advertised products to pick from yet. Type or paste ASINs instead."}
              </div>
            )}
          </div>

          {!campaignIds.length && !asins.length && (
            <div className="col-12">
              <div className="text-warning fs-8">
                Pick at least one campaign or ASIN, or switch back to every product.
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}
