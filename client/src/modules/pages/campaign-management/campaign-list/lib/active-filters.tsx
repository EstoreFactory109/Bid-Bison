import { Tag } from "antd";
import { DefaultPerPage, metrics_filter } from "../../../../../config";
import { adTypeLabel, capitalizeWord, numberWithCommas } from "../../../../../utils/format";

/** The list filters with nothing picked (the date range and marketplace are not filters here). */
export const CLEARED_CAMPAIGN_FILTERS = {
  page: 1,
  "per-page": DefaultPerPage,
  search_key: "",
  ad_type: null,
  campaign_name: "",
  targeting_settings: "",
  portfolio_id: null,
  state: null,
};

/** The metric filter's one empty row (the drawer always shows at least one). */
export const EMPTY_METRIC_ROWS = [{ attribute: null, operator: null, value: "" }];

/** A field of the list filters a chip clears, or one metric filter row (by its index). */
export type CampaignFilterChip =
  | { key: keyof typeof CLEARED_CAMPAIGN_FILTERS; label: string }
  | { key: "metric"; index: number; label: string };

const TARGETING_LABELS: Record<string, string> = { T00020: "Contextual", T00030: "Audiences" };
const METRIC_LABELS = metrics_filter.attributes_dd_data as Record<string, string>;
const OPERATOR_LABELS = metrics_filter.operators_dd_data as Record<string, string>;

/**
 * One chip per search word or filter the list on screen was asked for, in plain words
 * ("Search: All", "Type: Sponsored Products", "ACoS > 30").
 */
export const activeFilterChips = (
  filters: Record<string, any> | null | undefined,
  metricRows: any[] = [],
  portfolioList: any[] = []
): CampaignFilterChip[] => {
  const f = filters ?? {};
  const chips: CampaignFilterChip[] = [];
  const search = String(f.campaign_name ?? "").trim();
  if (search) chips.push({ key: "campaign_name", label: `Search: ${search}` });
  if (f.ad_type) chips.push({ key: "ad_type", label: `Type: ${adTypeLabel(f.ad_type)}` });
  if (f.state) chips.push({ key: "state", label: `Status: ${capitalizeWord(f.state)}` });
  if (f.portfolio_id) {
    const portfolio = (Array.isArray(portfolioList) ? portfolioList : []).find(
      (p) => String(p?.portfolioId) === String(f.portfolio_id)
    );
    chips.push({ key: "portfolio_id", label: `Portfolio: ${portfolio?.name ?? f.portfolio_id}` });
  }
  if (f.targeting_settings) {
    const t = String(f.targeting_settings);
    chips.push({ key: "targeting_settings", label: `Targeting: ${TARGETING_LABELS[t] ?? capitalizeWord(t)}` });
  }
  metricRows.forEach((row, index) => {
    if (row?.attribute == null || row?.operator == null || row?.value === "" || row?.value == null) return;
    const name = METRIC_LABELS[row.attribute] ?? row.attribute;
    const op = OPERATOR_LABELS[row.operator] ?? row.operator;
    chips.push({ key: "metric", index, label: `${name} ${op} ${row.value}` });
  });
  return chips;
};

/** "Showing 8 of 1,269 campaigns"; without the account total, "Showing 8 campaigns". */
export const showingLine = (shown: number, total: number | null | undefined): string => {
  const noun = (n: number) => (n === 1 ? "campaign" : "campaigns");
  if (typeof total === "number" && total >= shown) {
    return `Showing ${numberWithCommas(shown) || 0} of ${numberWithCommas(total) || 0} ${noun(total)}`;
  }
  return `Showing ${numberWithCommas(shown) || 0} ${noun(shown)}`;
};

interface Props {
  chips: CampaignFilterChip[];
  shown: number;
  totalUnfiltered: number | null;
  onClear: (chip: CampaignFilterChip) => void;
  onClearAll: () => void;
}

/** The search and filters narrowing the list, each with an X, and how much of the list shows. */
export const ActiveCampaignFilters = ({ chips, shown, totalUnfiltered, onClear, onClearAll }: Props) => {
  if (chips.length === 0) return null;
  return (
    <div className="d-flex flex-wrap align-items-center gap-2 px-6 pt-3">
      <span className="fw-semibold text-gray-700">{showingLine(shown, totalUnfiltered)}</span>
      {chips.map((chip) => (
        <Tag
          key={chip.key === "metric" ? `metric-${chip.index}` : chip.key}
          color="blue"
          closable
          onClose={(e) => {
            e.preventDefault();
            onClear(chip);
          }}
          style={{ marginInlineEnd: 0 }}
        >
          {chip.label}
        </Tag>
      ))}
      {chips.length > 1 && (
        <button type="button" className="btn btn-link btn-sm p-0" onClick={onClearAll}>
          Clear all
        </button>
      )}
    </div>
  );
};
