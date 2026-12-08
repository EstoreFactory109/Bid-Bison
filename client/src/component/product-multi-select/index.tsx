import { Checkbox, Select } from "antd";
import { useMemo } from "react";

/** A product the seller advertises, as `rule-management/get-advertised-asins` returns it. */
export interface PickerProduct {
  asin: string;
  sku?: string | null;
  title?: string | null;
  image?: string | null;
}

interface Props {
  products: PickerProduct[];
  value: string[];
  onChange: (asins: string[]) => void;
  loading?: boolean;
  size?: "small" | "middle" | "large";
  className?: string;
  placeholder?: string;
  /** Where the dropdown renders, for pickers inside a scrolling modal body. */
  getPopupContainer?: () => HTMLElement;
  /** Text when nothing matches (the default suits a loaded list). */
  emptyText?: string;
  /**
   * Products that cannot be picked here, with why (e.g. "In stock rule Low stock"): shown
   * greyed out; typed or pasted ones are dropped and handed to `onRefused`.
   */
  taken?: Record<string, string>;
  onRefused?: (asins: string[]) => void;
}

/** The product's picture, or a grey square when the listings report has none. */
const Thumb = ({ src, size }: { src?: string | null; size: number }) =>
  src ? (
    <img src={src} alt="" loading="lazy" style={{ width: size, height: size, objectFit: "contain", borderRadius: 4, background: "#fff", flexShrink: 0 }} />
  ) : (
    <span style={{ width: size, height: size, borderRadius: 4, background: "var(--bs-gray-200, #eff2f5)", display: "inline-block", flexShrink: 0 }} />
  );

/**
 * Pick products by picture, title, ASIN or SKU. The whole product list opens on click and
 * narrows as the seller types any of those; ASINs can still be typed or pasted (tags mode).
 * Selected products show as a small picture and the ASIN, so a long title cannot crowd the box.
 */
export default function ProductMultiSelect({ products, value, onChange, loading, size = "large", className, placeholder, getPopupContainer, emptyText, taken, onRefused }: Props) {
  const byAsin = useMemo(() => {
    const m = new Map<string, PickerProduct>();
    for (const p of products ?? []) {
      const asin = String(p?.asin ?? "").trim().toUpperCase();
      if (asin && !m.has(asin)) m.set(asin, { ...p, asin });
    }
    return m;
  }, [products]);

  // Chosen products as a Set: the options are rebuilt on every pick (one lookup per product).
  // Only products another rule took depend on it, so with nothing taken it is not needed.
  const chosen = useMemo(() => (taken ? new Set(value) : null), [taken, value]);
  const options = useMemo(
    () => [...byAsin.values()].map((p) => ({
      value: p.asin,
      label: p.asin,
      // Matched by filterOption: any part of the title, ASIN or SKU.
      search: `${p.asin} ${p.sku ?? ""} ${p.title ?? ""}`.toLowerCase(),
      disabled: !!taken?.[p.asin] && !chosen?.has(p.asin),
    })),
    [byAsin, taken, chosen],
  );

  return (
    <Select
      mode="tags"
      allowClear
      size={size}
      className={className}
      style={{ width: "100%" }}
      maxTagCount="responsive"
      tokenSeparators={[",", " ", "\n", "\t"]}
      placeholder={placeholder ?? "Search by product name, ASIN or SKU, or paste ASINs"}
      loading={loading}
      options={options}
      value={value}
      onChange={(v: string[]) => {
        const picked = (v || []).map((a) => String(a ?? "").trim().toUpperCase()).filter(Boolean);
        // Already chosen ones stay (an edited rule keeps what it has); new taken ones are refused.
        const refused = picked.filter((a) => taken?.[a] && !value.includes(a));
        if (refused.length) onRefused?.(refused);
        onChange(picked.filter((a) => !refused.includes(a)));
      }}
      filterOption={(input, option) => String((option as { search?: string } | undefined)?.search ?? option?.value ?? "").includes(input.trim().toLowerCase())}
      getPopupContainer={getPopupContainer}
      listHeight={340}
      listItemHeight={56}
      // A tick box on the left of each product instead of antd's small check on the right,
      // so what is picked reads at a glance. The click still goes to the option itself.
      menuItemSelectedIcon={null}
      optionRender={(o) => {
        const p = byAsin.get(String(o.value));
        return (
          <div className="d-flex align-items-center gap-3 py-1" style={{ minWidth: 0 }}>
            <Checkbox checked={value.includes(String(o.value))} tabIndex={-1} style={{ pointerEvents: "none" }} />
            <Thumb src={p?.image} size={40} />
            <div style={{ minWidth: 0 }}>
              <div className="text-truncate fw-semibold" style={{ maxWidth: "100%" }} title={p?.title ?? undefined}>{p?.title || String(o.value)}</div>
              <div className="text-muted fs-8">{String(o.value)}{p?.sku ? ` · SKU ${p.sku}` : ""}</div>
              {taken?.[String(o.value)] && <div className="text-warning fs-8">{taken[String(o.value)]}</div>}
            </div>
          </div>
        );
      }}
      tagRender={({ value: v, closable, onClose }) => {
        const p = byAsin.get(String(v));
        return (
          <span
            className="d-inline-flex align-items-center gap-1 border rounded px-1 me-1 my-1"
            style={{ fontSize: 12, lineHeight: "20px", background: "var(--bs-gray-100, #f9f9f9)" }}
            title={p?.title ?? undefined}
            onMouseDown={(e) => { e.preventDefault(); e.stopPropagation(); }}
          >
            <Thumb src={p?.image} size={18} />
            {String(v)}
            {closable && (
              <span role="button" aria-label={`Remove ${String(v)}`} className="ms-1 text-muted" style={{ cursor: "pointer" }} onClick={onClose}>×</span>
            )}
          </span>
        );
      }}
      notFoundContent={
        <div className="text-muted fs-8 px-3 py-2">
          {loading ? "Loading your products…" : emptyText ?? "No product matches. Type or paste an ASIN to add it."}
        </div>
      }
    />
  );
}
