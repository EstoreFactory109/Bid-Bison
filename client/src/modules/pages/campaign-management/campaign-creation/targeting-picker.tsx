import { Button, Empty, Input, Spin, Tag } from "antd";
import { useEffect, useMemo, useState } from "react";
import { httpClient } from "../../../../core/api/httpClient";

/** One thing a Sponsored Display / Sponsored TV ad group can target. */
export interface TargetItem {
  id: string;
  item_name: string;
  description?: string;
  expression_type: string;
  expression_value: string;
  kind?: "segment" | "category" | "product" | "genre" | "remarketing" | "audience_category" | "audience";
  /** Audience clauses (views / purchases / audience) come as Amazon's whole expression. */
  expression?: unknown[];
}

const SECTIONS: Record<string, string> = {
  remarketing: "Shoppers who viewed or bought",
  audience_category: "Shoppers interested in a category",
  audience: "Amazon audiences",
  segment: "Dynamic segment",
  category: "Recommended categories",
  product: "Recommended products",
  genre: "Content genres",
};

/**
 * Targeting step for the SD and TV wizards. SD: Amazon's recommendations for the products
 * picked in the previous step (categories, similar products) plus ASINs typed in by hand.
 * TV: the content genres, the only targets Amazon accepts for Sponsored TV.
 * The picks go to the backend with the ad group (see with-picks.ts).
 */
export default function TargetingPicker({ marketplaceId, adType, asins, selected, setSelected, tactic = "T00020" }: {
  marketplaceId: string;
  adType: "SD" | "TV";
  /** SD only: T00020 contextual (products, categories) or T00030 audiences. */
  tactic?: "T00020" | "T00030";
  asins: string[];
  selected: TargetItem[];
  setSelected: (items: TargetItem[]) => void;
}) {
  const [items, setItems] = useState<TargetItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [typed, setTyped] = useState("");
  const asinKey = asins.join(",");

  useEffect(() => {
    if (!marketplaceId) return;
    let cancelled = false;
    setLoading(true);
    const q = new URLSearchParams({ marketplace_id: marketplaceId, ad_type: adType, asins: asinKey, tactic });
    httpClient.get<any>(`advertising/new-campaign-creation/targeting-list?${q.toString()}`, {}, true).then((res) => {
      if (cancelled) return;
      setItems(res.status ? ((res as any).data?.records ?? []) : []);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [marketplaceId, adType, asinKey, tactic]);

  const picked = useMemo(() => new Set(selected.map((s) => s.id)), [selected]);
  const add = (list: TargetItem[]) => setSelected([...selected, ...list.filter((i) => !picked.has(i.id))]);
  const remove = (id: string) => setSelected(selected.filter((s) => s.id !== id));

  const shown = items.filter((i) => !search.trim() || `${i.item_name} ${i.description ?? ""}`.toLowerCase().includes(search.trim().toLowerCase()));
  const groups = Object.keys(SECTIONS)
    .map((k) => ({ key: k, title: SECTIONS[k], rows: shown.filter((i) => (i.kind ?? "product") === k) }))
    .filter((g) => g.rows.length);

  const addTyped = () => {
    const list = typed.split(/[\s,]+/).map((a) => a.trim().toUpperCase()).filter((a) => /^[A-Z0-9]{10}$/.test(a));
    add(list.map((a) => ({ id: `asin-${a}`, item_name: a, description: "Product you entered", expression_type: "asinSameAs", expression_value: a, kind: "product" })));
    setTyped("");
  };

  return (
    <div className="row g-5">
      <div className="col-lg-7">
        <div className="card card-flush h-100">
          <div className="card-header align-items-center">
            <h3 className="card-title fw-bold">{adType === "TV" ? "Choose content genres" : "Choose targets"}</h3>
          </div>
          <div className="card-body pt-0">
            {adType === "SD" && !asins.length && (
              <div className="text-muted fs-7 mb-3">Pick products in the previous step to see Amazon's recommended targets for them.</div>
            )}
            <Input allowClear placeholder="Search" value={search} onChange={(e) => setSearch(e.target.value)} className="mb-4" />
            {loading ? <div className="text-center py-10"><Spin /></div> : !groups.length ? (
              <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Nothing to show" />
            ) : (
              <div style={{ maxHeight: 420, overflowY: "auto" }}>
                {groups.map((g) => (
                  <div key={g.key} className="mb-5">
                    <div className="d-flex align-items-center justify-content-between mb-2">
                      <span className="fw-bold fs-6">{g.title} <span className="text-muted fs-8">({g.rows.length})</span></span>
                      <Button size="small" type="link" onClick={() => add(g.rows)}>Add all</Button>
                    </div>
                    {g.rows.map((d) => (
                      <div key={d.id} className="d-flex align-items-center justify-content-between rounded bg-light px-3 py-2 mb-2">
                        <div style={{ minWidth: 0 }}>
                          <div className="fw-semibold fs-7 text-truncate">{d.item_name}</div>
                          {d.description && <div className="text-muted fs-8 text-truncate">{d.description}</div>}
                        </div>
                        {picked.has(d.id)
                          ? <Tag color="green" bordered={false}>Added</Tag>
                          : <Button size="small" onClick={() => add([d])}>Add</Button>}
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            )}
            {adType === "SD" && (
              <div className="mt-4">
                <div className="fw-bold fs-6 mb-2">Add products by ASIN</div>
                <Input.TextArea rows={2} placeholder="Paste ASINs, separated by commas or new lines" value={typed} onChange={(e) => setTyped(e.target.value)} />
                <Button className="mt-2" size="small" onClick={addTyped} disabled={!typed.trim()}>Add ASINs</Button>
              </div>
            )}
          </div>
        </div>
      </div>
      <div className="col-lg-5">
        <div className="card card-flush h-100">
          <div className="card-header align-items-center">
            <h3 className="card-title fw-bold">{selected.length} target{selected.length === 1 ? "" : "s"} added</h3>
            {selected.length > 0 && <Button size="small" type="link" danger onClick={() => setSelected([])}>Remove all</Button>}
          </div>
          <div className="card-body pt-0" style={{ maxHeight: 520, overflowY: "auto" }}>
            {!selected.length ? (
              <div className="text-muted fs-7">
                {adType === "SD"
                  ? "Nothing added: the ad group will target products similar to the ones you advertise (Amazon's default)."
                  : "Nothing added: Amazon will show the ad to audiences relevant to your business."}
              </div>
            ) : selected.map((s) => (
              <div key={s.id} className="d-flex align-items-center justify-content-between border-bottom py-2">
                <div style={{ minWidth: 0 }}>
                  <div className="fw-semibold fs-7 text-truncate">{s.item_name}</div>
                  <div className="text-muted fs-8">{SECTIONS[s.kind ?? "product"] ?? ""}</div>
                </div>
                <Button size="small" type="text" danger onClick={() => remove(s.id)}>Remove</Button>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
