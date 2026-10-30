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
        source: "autopilot", source_name: "Scale Winners", created_at: now - 9 * day, older_count: 2,
        effect: { kind: "bid", days: 8, verdict: "worked", too_soon: false,
          reason: "Raising the bid worked: sales per day went up and ACoS stayed near the goal.",
          before: { days: 14, clicks: 210, spend: 98, sales: 392, orders: 14, acos: 25 },
          after: { days: 8, clicks: 160, spend: 74, sales: 336, orders: 12, acos: 22.02 } } }),
  row({ id: 8, entity_type: "campaign", entity_label: "Summer Sale", campaign_name: "Summer Sale", field: "state",
        old_value: "ENABLED", new_value: "PAUSED", created_at: now - 5 * hour }),
  row({ id: 7, entity_type: "keyword", entity_label: "trail shoes", field: "created", new_value: "0.45",
        source: "harvest", source_name: "Harvest Keywords", status: "undone", undone_at: now - 4 * hour,
        can_undo: false, cant_undo_reason: "Already undone.", created_at: now - 7 * hour }),
  row({ id: 6, entity_type: "negative_keyword", entity_label: "free shoes", field: "created",
        source: "harvest", created_at: now - day - 3 * hour,
        effect: { kind: "blocked", days: 0, verdict: null, reason: null, too_soon: false, after: null,
          before: { days: 30, clicks: 64, spend: 41.6, sales: 0, orders: 0, acos: null } } }),
  row({ id: 5, entity_type: "campaign", entity_label: "Brand Defense", campaign_name: "Brand Defense", field: "budget",
        old_value: "40", new_value: "30", source: "rule", source_name: "Liquidate", created_at: now - day - 6 * hour }),
  row({ id: 4, entity_type: "product_ad", entity_label: "B0C1234567", field: "state", old_value: "ENABLED", new_value: "PAUSED",
        source: "stock_guard", can_undo: false,
        cant_undo_reason: "Bid Bison switches this back on by itself when your stock comes back.", created_at: now - 3 * day }),
  row({ id: 3, entity_type: "keyword", entity_label: "kids sneakers", field: "bid", old_value: "1.2", new_value: "0.9",
        can_undo: false, cant_undo_reason: "This was changed again later. Undo the newer change first.", created_at: now - 4 * day }),
];

/** "View older changes" for the demo's "running shoes" bid. */
const OLDER = [
  row({ id: 21, entity_type: "keyword", entity_label: "running shoes", field: "bid", old_value: "0.8", new_value: "0.5",
        source: "rule", source_name: "Reduce ACoS", created_at: now - 20 * day, can_undo: false,
        effect: { kind: "bid", days: 11, verdict: "worked", too_soon: false, reason: "Lowering the bid worked: ACoS fell and sales held.",
          before: { days: 14, clicks: 300, spend: 240, sales: 480, orders: 16, acos: 50 },
          after: { days: 11, clicks: 190, spend: 95, sales: 370, orders: 13, acos: 25.68 } } }),
  row({ id: 20, entity_type: "keyword", entity_label: "running shoes", field: "bid", old_value: "0.6", new_value: "0.8",
        created_at: now - 40 * day, can_undo: false,
        effect: { kind: "bid", days: 20, verdict: "worse", too_soon: false, reason: "Raising the bid made ACoS worse without more sales.",
          before: { days: 14, clicks: 220, spend: 132, sales: 440, orders: 15, acos: 30 },
          after: { days: 20, clicks: 420, spend: 336, sales: 650, orders: 21, acos: 51.69 } } }),
];

function answer(req: DemoRequest) {
  if (req.path === "history/group") {
    const head = ITEMS.find((i) => String(i["entity_label"]) === "running shoes");
    return demoOk({ items: head ? [head, ...OLDER] : [], currency: "$" });
  }
  if (req.path !== "history") return undefined;
  const fresh = req.scenario !== "full";
  const who = String(req.params?.["who"] ?? "all");
  const since = Number(req.params?.["since"] ?? 0) || 0;
  const until = Number(req.params?.["until"] ?? 0) || Infinity;
  const items = fresh ? [] : ITEMS.filter((i) =>
    (who === "all" || (who === "you" ? i.source === "you" : who === "autopilot" ? i.source === "autopilot"
      : who === "outside" ? i.source === "outside" : i.source !== "you" && i.source !== "outside"))
    && Number(i.created_at) >= since && Number(i.created_at) < until);
  return demoOk({ items, has_more: false, page: 1, currency: "$" });
}

registerDemo("history", [{ match: /^history(\/group)?$/, methods: ["get"], handler: answer }]);
