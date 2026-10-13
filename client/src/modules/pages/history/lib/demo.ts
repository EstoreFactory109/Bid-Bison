/**
 * Demo fixtures for the History page. A handful of changes covering every kind of row the
 * page draws: up, down, paused, added, blocked, an undone one, and some that cannot be undone.
 */
import { demoOk, registerDemo, type DemoRequest } from "../../../../core/demo/demo-mode";

const now = Math.floor(Date.now() / 1000);
const hour = 3600;
const day = 86_400;

const row = (over: Record<string, unknown>): Record<string, unknown> => ({
  ad_type: "SP", entity_id: "1", match_type: null, campaign_id: "c1", campaign_name: "Shoes – Exact",
  ad_group_name: null, old_value: null, new_value: null, source: "you", source_name: null,
  status: "done", undo_of_id: null, undone_at: null, can_undo: true, cant_undo_reason: null,
  ...over,
});

const ITEMS = [
  row({ id: 9, entity_type: "keyword", entity_label: "running shoes", field: "bid", old_value: "0.5", new_value: "0.65",
        source: "autopilot", source_name: "Scale Winners", created_at: now - 2 * hour }),
  row({ id: 8, entity_type: "campaign", entity_label: "Summer Sale", campaign_name: "Summer Sale", field: "state",
        old_value: "ENABLED", new_value: "PAUSED", created_at: now - 5 * hour }),
  row({ id: 7, entity_type: "keyword", entity_label: "trail shoes", field: "created", new_value: "0.45",
        source: "harvest", source_name: "Harvest Keywords", status: "undone", undone_at: now - 4 * hour,
        can_undo: false, cant_undo_reason: "Already undone.", created_at: now - 7 * hour }),
  row({ id: 6, entity_type: "negative_keyword", entity_label: "free shoes", field: "created",
        source: "harvest", created_at: now - day - 3 * hour }),
  row({ id: 5, entity_type: "campaign", entity_label: "Brand Defense", campaign_name: "Brand Defense", field: "budget",
        old_value: "40", new_value: "30", source: "rule", source_name: "Liquidate", created_at: now - day - 6 * hour }),
  row({ id: 4, entity_type: "product_ad", entity_label: "B0C1234567", field: "state", old_value: "ENABLED", new_value: "PAUSED",
        source: "stock_guard", can_undo: false,
        cant_undo_reason: "Bid Bison switches this back on by itself when your stock comes back.", created_at: now - 3 * day }),
  row({ id: 3, entity_type: "keyword", entity_label: "kids sneakers", field: "bid", old_value: "1.2", new_value: "0.9",
        can_undo: false, cant_undo_reason: "This was changed again later. Undo the newer change first.", created_at: now - 4 * day }),
];

/** The Undo dialog's three choices, for the demo's bid and budget rows. */
function undoOptions(id: number) {
  const it = ITEMS.find((i) => Number(i["id"]) === id);
  const isValue = it && (it["field"] === "bid" || it["field"] === "budget");
  return demoOk({
    choosable: !!isValue,
    current: it?.["new_value"] ?? null,
    last: it?.["old_value"] ?? null,
    first: isValue ? (it!["field"] === "bid" ? "0.35" : "50") : null,
    first_at: now - 60 * day,
    min: it?.["field"] === "bid" ? 0.02 : 1,
    decimals: 2,
    currency: "$",
  });
}

function answer(req: DemoRequest) {
  const m = /^history\/(\d+)\/undo-options$/.exec(req.path);
  if (m) return undoOptions(Number(m[1]));
  if (req.path !== "history") return undefined;
  const fresh = req.scenario !== "full";
  const who = String(req.params?.["who"] ?? "all");
  const since = Number(req.params?.["since"] ?? 0) || 0;
  const until = Number(req.params?.["until"] ?? 0) || Infinity;
  const items = fresh ? [] : ITEMS.filter((i) =>
    (who === "all" || (who === "you" ? i.source === "you" : who === "autopilot" ? i.source === "autopilot" : i.source !== "you"))
    && Number(i.created_at) >= since && Number(i.created_at) < until);
  return demoOk({ items, has_more: false, page: 1, currency: "$" });
}

registerDemo("history", [{ match: /^history(\/\d+\/undo-options)?$/, methods: ["get"], handler: answer }]);
