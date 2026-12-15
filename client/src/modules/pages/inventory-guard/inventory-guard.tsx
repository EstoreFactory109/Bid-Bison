import { Alert, Modal as AntModal, Popconfirm, Select, Switch, Table, Tag, Tooltip, message } from "antd";
import dayjs from "dayjs";
import React, { useContext, useEffect, useState } from "react";
import { MakeApiCall } from "../../../apis/make-api-call";
import { GlobalContext } from "../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  getPreferredMarketplaceId,
} from "../../../config";
import ActionLogModal from "../rule-book/lib/action-log-modal";
import StockRuleModal from "./lib/stock-rule-modal";
import { useStockRuleLists } from "./lib/use-stock-rule-lists";
import AutomationNote from "../../../component/automation-note";
import { sameProductsText } from "../../../utils/stock-rule-text";

/**
 * Stock Rules — the Automation page's third tab.
 *
 * One job: pause a product's ads when its days of stock cover run low, and put
 * them back when it is restocked. It lives beside Rule Book rather than inside it
 * because the Rule Book form asks for an ad type, a rule type, a schedule and a
 * time period, and a stock rule has one valid answer for each — so it had to
 * disable a third of its own fields to show this one thing.
 *
 * The storage is shared: every row here is an ordinary master rule with a single
 * 'products' sub-rule, run by the same rule-evaluation worker and logged to the
 * same place. `rule_type = "inventory"` on the master is the only thing keeping
 * the two lists apart, which is why the Rule Book list excludes it.
 */
const InventoryGuard = ({ embedded = false }: { embedded?: boolean }) => {
  const contextValue = useContext(GlobalContext);
  // Agencies manage rules for their clients through the broadcast flow, not here.
  const isAgency = contextValue?.data?.user_type == 2;

  const [marketplaceList, setMarketplaceList] = useState<any[]>([]);
  const [marketplaceId, setMarketplaceId] = useState<string | null>(null);
  const [currencyList, setCurrencyList] = useState<Record<string, string>>({});
  const [marketplaceName, setMarketplaceName] = useState("");

  const [rules, setRules] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [togglingId, setTogglingId] = useState<number | null>(null);
  const [runningId, setRunningId] = useState<number | null>(null);

  // The two pickers the dialog needs, through the same hook the Autopilot page uses — a
  // second copy of these fetches would drift, and a seller would get a working picker on one
  // screen and an empty one on the other for the same account.
  const { campaignList, asinList, asinListFailed } = useStockRuleLists(marketplaceId);
  // Tracked so the picker can say "could not load" instead of "nothing found" —
  // silence made a broken endpoint and an unsynced report look identical.

  const [modalOpen, setModalOpen] = useState(false);

  // Opened straight from elsewhere — the Autopilot page's "Not set up" row links here with
  // ?new=1 so a seller who noticed stock rules were missing lands on the form rather than
  // on a list they then have to find a button in. The flag is stripped immediately, or a
  // refresh would reopen the dialog they had just closed.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('new') !== '1') return;
    params.delete('new');
    const qs = params.toString();
    window.history.replaceState({}, '', window.location.pathname + (qs ? `?${qs}` : ''));
    setEditing(null);
    setModalOpen(true);
  }, []);
  const [editing, setEditing] = useState<any>(null);

  const [logOpen, setLogOpen] = useState(false);
  const [logRule, setLogRule] = useState<any>(null);

  useEffect(() => {
    if (isAgency) { setLoading(false); return; }
    void bootstrap();
  }, [contextValue?.data?.selected_sub_user]);

  const bootstrap = async () => {
    const marketplace = await GetMarketplaceDropdown();
    const list = marketplace?.marketplace_list || [];
    if (!list.length) { setLoading(false); return; }

    const preferred = getPreferredMarketplaceId(list);
    setMarketplaceList(list);
    setCurrencyList(marketplace?.currency_list || {});
    setMarketplaceId(preferred);
    setMarketplaceName(list.find((m: any) => m?.marketplace_id === preferred)?.marketplace || "");
    await loadRules(preferred);
  };

  const loadRules = async (mpId: string | null) => {
    if (!mpId) return;
    setLoading(true);
    const response = await MakeApiCall(
      // 50 is a page size, not a limit on ambition: each row costs one extra
      // get-rule call below to read its thresholds, and a seller has a handful of
      // stock rules per marketplace, not hundreds.
      `rule-management/get-rules?marketplace_id=${mpId}&rule_type=inventory&per-page=50`,
      "get",
      null,
      true
    );
    setLoading(false);
    if (!response?.status) {
      setRules([]);
      DisplayNotification("error", "Error", response?.message);
      return;
    }
    const d = response?.data as any;
    const rows = Array.isArray(d?.records) ? d.records : [];

    // The list endpoint returns masters only, so each row's thresholds are fetched
    // one level down. Done in parallel and tolerantly: a row whose detail fails
    // still lists, just without its numbers.
    const detailed = await Promise.all(
      rows.map(async (r: any) => {
        const detail = await MakeApiCall(`rule-management/get-rule/${r.id}`, "get", null, true);
        const body = (detail?.data as any)?.data ?? detail?.data;
        return {
          ...r,
          sub_rule_list: body?.sub_rules || [],
        };
      })
    );
    setRules(detailed);
  };

  const onMarketplaceChange = async (mpId: string) => {
    setMarketplaceId(mpId);
    setMarketplaceName(
      marketplaceList.find((m: any) => m?.marketplace_id === mpId)?.marketplace || ""
    );
    await loadRules(mpId);
  };

  const toggleStatus = async (row: any) => {
    const next = row?.rule_status === "ACTIVE" ? "INACTIVE" : "ACTIVE";
    setTogglingId(row.id);
    // Flipped locally first so the switch responds at once; the reload below is
    // what makes it authoritative.
    setRules((prev) => prev.map((r) => (r.id === row.id ? { ...r, rule_status: next } : r)));
    const response = await MakeApiCall(
      `rule-management/update-status-rule/${row.id}`,
      "put",
      { rule_status: next },
      true
    );
    setTogglingId(null);
    if (response?.status) DisplayNotification("success", "Success", response?.message);
    else DisplayNotification("error", "Error", response?.message);
    await loadRules(marketplaceId);
  };

  const runNow = async (row: any, mode: "preview" | "live") => {
    setRunningId(row.id);
    message.loading(mode === "live" ? "Applying…" : "Running preview…", 0);
    const response = await MakeApiCall(
      `rule-management/run-rule/${row.id}`,
      "post",
      { mode },
      true
    );
    setRunningId(null);
    message.destroy();
    if (response?.status) {
      DisplayNotification(
        "success",
        "Success",
        mode === "live"
          ? response?.message
          : "Preview finished, open Logs to see what it would do."
      );
    } else {
      DisplayNotification("error", "Error", response?.message);
    }
  };

  const confirmRunLive = (row: any) => {
    AntModal.confirm({
      title: "Run this stock rule live?",
      content:
        "Any product already below your pause level for two days running will have its ads paused now, across Sponsored Products and Sponsored Display. Products back above the resume level will have the ads this rule paused switched on again.",
      okText: "Run live",
      okButtonProps: { danger: true },
      cancelText: "Cancel",
      onOk: () => runNow(row, "live"),
    });
  };

  const remove = async (row: any) => {
    const response = await MakeApiCall(
      `rule-management/master-rule/${row.id}`,
      "DELETE",
      null,
      true
    );
    if (response?.status) DisplayNotification("success", "Success", response?.message);
    else DisplayNotification("error", "Error", response?.message);
    await loadRules(marketplaceId);
  };

  /** Reads a days_of_stock threshold back out of a stored criteria array. */
  const daysFrom = (raw: any): string => {
    const rows = Array.isArray(raw)
      ? raw
      : (() => { try { return JSON.parse(raw || "[]"); } catch { return []; } })();
    const v = rows.find((c: any) => c?.attribute === "days_of_stock")?.value;
    return v === undefined || v === null || v === "" ? "" : String(v);
  };

  const subOf = (row: any) => (row?.sub_rule_list || [])[0] || {};

  const columns: any[] = [
    {
      title: "#",
      width: 44,
      render: (_: any, __: any, i: number) => i + 1,
    },
    {
      title: "Rule",
      // No fixed width: the one column that takes the room left, so the table fits the page.
      render: (row: any) => (
        <div>
          <div className="fw-bolder">{row?.name || "-"}</div>
          <div className="text-muted fs-8">
            {row?.rule_mode === "manual" ? "Manual, runs on demand" : "Checked daily"}
          </div>
          {/* Another rule on exactly the same products: both run, the stricter one wins (sameProductsText). */}
          {row?.stock?.same_products_as?.length > 0 && (
            <Tooltip title={sameProductsText(row.stock.same_products_as)}>
              <Tag color="orange" bordered={false} className="mt-1">Same products as another rule</Tag>
            </Tooltip>
          )}
          {/* On but manual looks like it is watching stock and is not: it only runs on Run. */}
          {row?.rule_mode === "manual" && row?.rule_status === "ACTIVE" && (
            <Tooltip title={'This rule is on, but it never runs by itself. Edit it and turn on "Checked daily" so it watches your stock every day.'}>
              <Tag color="orange" bordered={false} className="mt-1">Not running automatically</Tag>
            </Tooltip>
          )}
        </div>
      ),
    },
    {
      title: "Pause below",
      width: 105,
      render: (row: any) => {
        // The level as the stock guard reads it (from the list itself); the per-rule detail
        // is only a fallback for an older server.
        const d = row?.stock ? (row.stock.pause_below_days ?? "") : daysFrom(subOf(row)?.criteria);
        if (d !== "") return <Tag color="volcano" bordered={false}>{d} days</Tag>;
        // A rule that only lowers bids (bands, no pause level) pauses nothing on purpose.
        if ((row?.stock?.max_bid_bands ?? []).length) {
          return (
            <Tooltip title="This rule only lowers the max bid by days of stock. The ads stay on.">
              <Tag color="blue" bordered={false}>Never, bids only</Tag>
            </Tooltip>
          );
        }
        return (
          <Tooltip title="This rule has no pause level Bid Bison can read, so it never pauses anything. Edit it and save a level.">
            <Tag color="red" bordered={false}>Not set</Tag>
          </Tooltip>
        );
      },
    },
    {
      title: "Re-enable at",
      width: 115,
      render: (row: any) => {
        const d = row?.stock ? (row.stock.resume_at_days ?? "") : daysFrom(subOf(row)?.negative_criteria);
        if (row?.stock && row.stock.pause_below_days == null && (row.stock.max_bid_bands ?? []).length) {
          return <span className="text-muted fs-8">Not needed</span>;
        }
        return d ? (
          <Tag color="green" bordered={false}>{d} days</Tag>
        ) : (
          <Tooltip title="Ads come back as soon as stock is no longer below the pause level.">
            <span className="text-muted fs-8">As soon as it clears</span>
          </Tooltip>
        );
      },
    },
    {
      title: "Max bid by stock",
      width: 190,
      render: (row: any) => {
        // The bands as the guard reads them, and the caps they hold right now (stock_bid_caps).
        const bands: any[] = row?.stock?.max_bid_bands ?? [];
        const caps: any[] = row?.stock?.active_caps ?? [];
        if (!bands.length) return <span className="text-muted fs-8">None</span>;
        const products = new Set(caps.map((c) => c.asin)).size;
        return (
          <div>
            {bands.map((b, i) => (
              <Tag key={i} bordered={false} color="blue" className="mb-1" style={{ whiteSpace: "normal" }}>
                {b.max_days == null ? `${b.min_days}+ days` : `${b.min_days} to ${b.max_days} days`}: {b.bid_pct != null ? `${b.bid_pct}% of bid` : `max ${b.max_bid}`}
              </Tag>
            ))}
            {products > 0 ? (
              <Tooltip
                title={caps.slice(0, 30).map((c) => `${c.asin}: ${c.bid_pct != null ? `${c.bid_pct}% of bid on ${c.keywords ?? 0} keyword${c.keywords === 1 ? "" : "s"}, lowest max ${c.max_bid}` : `max ${c.max_bid}`} (${c.days_of_cover == null ? "unlimited cover" : `${Math.round(c.days_of_cover * 10) / 10} days of cover`}) in ${c.campaign_name || c.campaign_id || "an ad group"}`).join("\n")}
                overlayStyle={{ whiteSpace: "pre-line" }}
              >
                <div className="fs-8 text-primary" style={{ cursor: "help" }}>Holding bids for {products} product{products === 1 ? "" : "s"} now</div>
              </Tooltip>
            ) : (
              <div className="fs-8 text-muted">No product in a band now</div>
            )}
          </div>
        );
      },
    },
    {
      title: "Products watched",
      width: 125,
      render: (row: any) => {
        const sub = subOf(row);
        const asins = Array.isArray(sub?.asin_included) ? sub.asin_included : [];
        if (asins.length) {
          return (
            <Tooltip title={asins.join(", ")}>
              <span>{asins.length} ASIN{asins.length === 1 ? "" : "s"}</span>
            </Tooltip>
          );
        }
        const cl = sub?.campaign_list;
        const count = cl && typeof cl === "object" ? Object.keys(cl).length : 0;
        if (count) {
          return <span>Everything in {count} campaign{count === 1 ? "" : "s"}</span>;
        }
        // No campaigns and no ASINs is the default, not a gap: the rule covers the
        // whole marketplace.
        return (
          <Tag color="blue" bordered={false}>All products</Tag>
        );
      },
    },
    {
      title: "Last run",
      width: 105,
      // last_run_at is stamped by every run — scheduled or "Run now". This column used
      // to read previous_execution_time, which only the scheduled sweep writes, so a
      // stock rule in manual mode (the sweep never touches those) said "Not run yet"
      // however many times it had been run. previous_execution_time remains the
      // fallback for rules that ran before the column existed.
      render: (row: any) => {
        const ts = row?.last_run_at || row?.previous_execution_time;
        return ts
          ? dayjs(Number(ts) * 1000).format("MMM DD, YYYY")
          : <span className="text-muted fs-8">Not run yet</span>;
      },
    },
    {
      title: "Active",
      width: 65,
      render: (row: any) => (
        <Switch
          size="small"
          loading={togglingId === row.id}
          checked={row?.rule_status === "ACTIVE"}
          onChange={() => toggleStatus(row)}
        />
      ),
    },
    {
      title: "Actions",
      width: 230,
      // Labelled buttons (icons alone were names on hover only). They wrap onto a second line
      // rather than widening the table. Run live and Delete each ask first.
      render: (row: any) => (
        <div className="d-flex flex-wrap align-items-center gap-1">
          <button
            type="button"
            className="btn btn-light-primary btn-sm px-3 py-1"
            onClick={() => { setEditing(row); setModalOpen(true); }}
          >
            <i className="ki-outline ki-pencil fs-6 me-1" />Edit
          </button>

          <Tooltip title="Works out what it would do now, changes nothing">
            <button
              type="button"
              className="btn btn-light-warning btn-sm px-3 py-1"
              disabled={runningId === row.id}
              onClick={() => runNow(row, "preview")}
            >
              <i className="ki-outline ki-eye fs-6 me-1" />Preview
            </button>
          </Tooltip>

          <Tooltip title="Runs it now and pauses or re-enables ads on Amazon (asks first)">
            <button
              type="button"
              className="btn btn-light-success btn-sm px-3 py-1"
              disabled={runningId === row.id}
              onClick={() => confirmRunLive(row)}
            >
              <i className="ki-outline ki-rocket fs-6 me-1" />Run live
            </button>
          </Tooltip>

          <button
            type="button"
            className="btn btn-light-info btn-sm px-3 py-1"
            onClick={() => { setLogRule(row); setLogOpen(true); }}
          >
            <i className="ki-outline ki-document fs-6 me-1" />Logs
          </button>

          <Popconfirm
            title="Delete this stock rule?"
            description="Ads it has already paused stay paused, switch them on in Amazon, or resume them before deleting."
            okText="Delete"
            okButtonProps={{ danger: true }}
            onConfirm={() => remove(row)}
          >
            <button type="button" className="btn btn-light-danger btn-sm px-3 py-1">
              <i className="ki-outline ki-trash fs-6 me-1" />Delete
            </button>
          </Popconfirm>
        </div>
      ),
    },
  ];

  if (isAgency) {
    return (
      <div className={embedded ? "" : "container-fluid"}>
        <div className="alert alert-warning py-3 px-4 fs-7" style={{ borderRadius: 6 }}>
          <i className="ki-outline ki-information-5 fs-5 me-2 text-warning" />
          Stock rules are set up inside each client's own account. Switch to a client
          from User Accounts to add one.
        </div>
      </div>
    );
  }

  return (
    <div className={embedded ? "" : "container-fluid"}>
      <div className="card">
        <div className="card-header d-flex align-items-center justify-content-between">
          <div>
            <h3 className="card-title fw-bolder mb-1">Stock Rules</h3>
            <div className="text-muted fs-8">
              Pause a product's ads before it runs out, and put them back when it is
              restocked, across Sponsored Products and Sponsored Display.
            </div>
          </div>

          <div className="d-flex align-items-center gap-3">
            {marketplaceList.length > 1 && (
              <Select
                size="large"
                style={{ minWidth: 200 }}
                value={marketplaceId}
                onChange={onMarketplaceChange}
                options={marketplaceList.map((m: any) => ({
                  value: m?.marketplace_id,
                  label: m?.marketplace,
                }))}
              />
            )}
            <button
              className="btn btn-primary fs-7 fw-bold"
              disabled={!marketplaceId}
              onClick={() => { setEditing(null); setModalOpen(true); }}
            >
              Add Stock Rule
            </button>
          </div>
        </div>

        <div className="card-body py-4">
          <div className="alert alert-light-primary py-3 px-4 fs-8 mb-4" style={{ borderRadius: 6 }}>
            <i className="ki-outline ki-information-5 fs-5 me-2 text-primary" />
            Needs Seller Central (SP-API) connected: days of stock is worked out from
            your inventory and sales reports. A product with too little sales history,
            or none of it yet synced, is left alone and the reason is written to the
            rule's log.
          </div>

          <AutomationNote target="stock" what="stock rules" className="mb-5" />

          {/* The rule's inputs have stopped arriving: it may not pause in time. */}
          {rules.find((r: any) => r?.stock?.data_warning)?.stock?.data_warning && (
            <Alert
              className="mb-4"
              type="warning"
              showIcon
              message={rules.find((r: any) => r?.stock?.data_warning)?.stock?.data_warning}
              description="Each rule's log has a run summary with what it checked, what it paused and which products it could not judge."
            />
          )}
          <Table
            columns={columns}
            dataSource={rules}
            rowKey="id"
            loading={loading}
            pagination={false}
            // No forced horizontal scroll: the columns above fit a normal screen (the Rule
            // column takes what is left, tags and buttons wrap). A very narrow window still scrolls.
            scroll={{ x: 900 }}
            locale={{
              emptyText: loading ? " " : (
                <div className="py-10 text-center">
                  <div className="fw-bolder mb-1">No stock rules yet</div>
                  <div className="text-muted fs-8">
                    Add one to stop paying for clicks on products that are about to sell out.
                  </div>
                </div>
              ),
            }}
          />
        </div>
      </div>

      {modalOpen && (
        <StockRuleModal
          show={modalOpen}
          rule={editing}
          campaignList={campaignList}
          advertisedAsinList={asinList}
          asinListFailed={asinListFailed}
          marketplaceId={marketplaceId}
          marketplaceName={marketplaceName}
          onHide={() => { setModalOpen(false); setEditing(null); }}
          onSuccess={() => loadRules(marketplaceId)}
        />
      )}

      {logOpen && (
        <ActionLogModal
          show={logOpen}
          selectedActionLog={logRule}
          selectedMarketplace={marketplaceId}
          currencySign={marketplaceId ? currencyList[marketplaceId] : undefined}
          onHide={() => { setLogOpen(false); setLogRule(null); }}
        />
      )}
    </div>
  );
};

export default InventoryGuard;
