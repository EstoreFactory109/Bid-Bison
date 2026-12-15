import { Button, DatePicker, Empty, Input, Segmented, Select, Skeleton, Tag, Tooltip } from "antd";
import dayjs, { type Dayjs } from "dayjs";
import {
  ArrowDownOutlined,
  ArrowUpOutlined,
  CheckCircleFilled,
  ClockCircleOutlined,
  DeleteOutlined,
  EditOutlined,
  InfoCircleOutlined,
  PauseCircleOutlined,
  PlayCircleOutlined,
  PlusCircleOutlined,
  RobotOutlined,
  StopOutlined,
  UndoOutlined,
  UserOutlined,
} from "@ant-design/icons";
import { useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { httpClient } from "../../../core/api/httpClient";
import { useLatestRequest } from "../../../core/report/useLatestRequest";
import { isDemoMode } from "../../../core/demo/demo-mode";
import { GlobalContext } from "../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  GetMarketplaceList,
  getPreferredMarketplaceId,
} from "../../../config";
import { DEMO_MARKETPLACE } from "../autopilot/lib/demo";
import { dayHeading, dayParam, describe, effectLine, VERDICT_LOOK, verdictKey, type ChangeKind, type HistoryItem } from "./lib/describe";
import UndoModal from "./lib/undo-modal";
import AccountActivity, { type ActivityItem } from "./lib/account-activity";

/**
 * History — every change to the seller's ads, newest first, with one Undo per change.
 *
 * Written for someone who has never run an ad. So: one sentence per change, a big coloured
 * icon that says up / down / paused / added at a glance, three "who" choices and four "when"
 * choices, and nothing else. No tables, no columns, no jargon.
 *
 * Undo opens lib/undo-modal.tsx: one Yes / No question, always one step back to the value
 * from just before that change (undo again to go further). When a change cannot be undone,
 * the row says why in a tooltip instead of showing a button that would only fail.
 */

type Who = "all" | "you" | "auto" | "autopilot" | "outside";
type When = "today" | "7d" | "30d" | "all" | "pick";
/** Type of change (`GET /history?kind=`, backend utils/history-kind.util.ts). */
type Kind = "all" | "bid" | "budget" | "added" | "negative" | "state" | "placement" | "strategy" | "schedule" | "other";

const KIND_OPTIONS: Array<{ label: string; value: Kind }> = [
  { label: "All types of change", value: "all" },
  { label: "Bids", value: "bid" },
  { label: "Budgets", value: "budget" },
  { label: "Keywords and products added", value: "added" },
  { label: "Search terms blocked, negatives", value: "negative" },
  { label: "Paused or turned on", value: "state" },
  { label: "Placements and reach", value: "placement" },
  { label: "Strategies and rules", value: "strategy" },
  { label: "Day-parting schedules", value: "schedule" },
  { label: "Other changes", value: "other" },
];

/** "a", "a or b", "a, b or c". */
const orList = (parts: string[]): string =>
  parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} or ${parts[parts.length - 1]}`;

const WHO_OPTIONS = [
  { label: "Everyone", value: "all" },
  { label: "Me", value: "you" },
  { label: "Bid Bison", value: "auto" },
  { label: "Autopilot", value: "autopilot" },
  { label: "Outside Bid Bison", value: "outside" },
];

const WHEN_OPTIONS = [
  { label: "Today", value: "today" },
  { label: "7 days", value: "7d" },
  { label: "30 days", value: "30d" },
  { label: "All", value: "all" },
  { label: "Pick a date", value: "pick" },
];

/** The icon for each kind of change, and the Metronic colour family it is drawn in. */
const KIND_LOOK: Record<ChangeKind, { icon: ReactNode; tone: string }> = {
  up:       { icon: <ArrowUpOutlined />,     tone: "success" },
  down:     { icon: <ArrowDownOutlined />,   tone: "warning" },
  paused:   { icon: <PauseCircleOutlined />, tone: "secondary" },
  on:       { icon: <PlayCircleOutlined />,  tone: "success" },
  added:    { icon: <PlusCircleOutlined />,  tone: "primary" },
  blocked:  { icon: <StopOutlined />,        tone: "danger" },
  removed:  { icon: <DeleteOutlined />,      tone: "danger" },
  schedule: { icon: <ClockCircleOutlined />, tone: "info" },
  other:    { icon: <EditOutlined />,        tone: "secondary" },
};

/**
 * The [since, until) window for a "when" choice, as unix seconds in the seller's own time
 * zone. "Pick a date" uses the dates they chose: one day (Sep 11 → Sep 11) or a span.
 */
function windowOf(when: When, picked: [Dayjs, Dayjs] | null): { since: number | null; until: number | null } {
  if (when === "pick") {
    if (!picked) return { since: null, until: null };
    return {
      since: picked[0].startOf("day").unix(),
      until: picked[1].add(1, "day").startOf("day").unix(),
    };
  }
  return { since: sinceOf(when), until: null };
}

function sinceOf(when: When): number | null {
  const now = new Date();
  if (when === "all" || when === "pick") return null;
  if (when === "today") return Math.floor(new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime() / 1000);
  const days = when === "7d" ? 7 : 30;
  return Math.floor(now.getTime() / 1000) - days * 86_400;
}

const timeOf = (unix: number): string =>
  new Date(unix * 1000).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });

export default function History() {
  const contextValue: any = useContext(GlobalContext);

  const [marketplaceList, setMarketplaceList] = useState<any[]>([]);
  const [marketplaceId, setMarketplaceId] = useState<string | null>(null);
  // ?who=outside (the Keyword Report's "changes made outside Bid Bison" link) opens that filter.
  const [who, setWho] = useState<Who>(() => {
    const w = new URLSearchParams(window.location.search).get("who");
    return (["you", "auto", "autopilot", "outside"] as string[]).includes(String(w)) ? (w as Who) : "all";
  });
  // Newest first by default; "Oldest first" reads the account's story from the start.
  const [order, setOrder] = useState<"newest" | "oldest">("newest");
  // ?day=YYYY-MM-DD (a timeline line on the Autopilot page) opens that one day.
  const [linkedDay] = useState(() => { try { return dayParam(window.location.search); } catch { return null; } });
  const [when, setWhen] = useState<When>(linkedDay ? "pick" : "30d");
  const [picked, setPicked] = useState<[Dayjs, Dayjs] | null>(linkedDay ? [dayjs(linkedDay), dayjs(linkedDay)] : null);
  // "Pick a date" opens the calendar straight away; one click, not two.
  const [pickerOpen, setPickerOpen] = useState(false);
  const [searchInput, setSearchInput] = useState("");
  // ?kind=negative opens one type of change.
  const [kind, setKind] = useState<Kind>(() => {
    const k = new URLSearchParams(window.location.search).get("kind");
    return KIND_OPTIONS.some((o) => o.value === k) ? (k as Kind) : "all";
  });
  // Opened from a strategy's "See every change it made": only that strategy's changes.
  const [ruleFilter, setRuleFilter] = useState<{ id: number; name: string } | null>(() => {
    try {
      const q = new URLSearchParams(window.location.search);
      const id = Number(q.get("rule"));
      return Number.isInteger(id) && id > 0 ? { id, name: q.get("rule_name") || "this strategy" } : null;
    } catch { return null; }
  });
  const [search, setSearch] = useState("");

  const [items, setItems] = useState<HistoryItem[]>([]);
  const [currency, setCurrency] = useState("$");
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [confirming, setConfirming] = useState<HistoryItem | null>(null);
  // Shown in place of the empty list: what Bid Bison did on the account in the same period.
  const [activity, setActivity] = useState<{ items: ActivityItem[]; hasActiveStrategy: boolean } | null>(null);

  // Responses can come back out of order when the seller clicks quickly; only the newest
  // request is allowed to fill the list.
  const beginRequest = useLatestRequest();

  useEffect(() => {
    (async () => {
      const dropdown = isDemoMode() ? null : await GetMarketplaceDropdown();
      const list = isDemoMode() ? [DEMO_MARKETPLACE] : (dropdown?.marketplace_list || []);
      setMarketplaceList(list);
      const preferred = getPreferredMarketplaceId(list);
      setMarketplaceId(preferred);
      if (!preferred) setLoading(false);
    })();
    // An agency switching client re-reads the marketplaces; switching ads account remounts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [contextValue?.data?.selected_sub_user]);

  // Typing is not a request per keystroke.
  useEffect(() => {
    const t = setTimeout(() => setSearch(searchInput.trim()), 400);
    return () => clearTimeout(t);
  }, [searchInput]);

  const load = async (nextPage: number) => {
    if (!marketplaceId) return;
    const isLatest = beginRequest();
    const win = windowOf(when, picked);
    if (nextPage === 1) setLoading(true); else setLoadingMore(true);

    const res = await httpClient.get<any>("history", {
      marketplace_id: marketplaceId,
      who,
      ...(win.since != null ? { since: win.since } : {}),
      ...(win.until != null ? { until: win.until } : {}),
      ...(search ? { q: search } : {}),
      ...(ruleFilter ? { rule_id: ruleFilter.id } : {}),
      ...(kind !== "all" ? { kind } : {}),
      order,
      page: nextPage,
    }, true);

    if (!isLatest()) return;
    if (res.status) {
      const data = (res.data as any)?.data ?? {};
      const rows: HistoryItem[] = Array.isArray(data.items) ? data.items : [];
      setItems((prev) => (nextPage === 1 ? rows : [...prev, ...rows]));
      setHasMore(Boolean(data.has_more));
      setCurrency(data.currency || "$");
      setPage(nextPage);

      // No changes at all for the plain view: show the account's activity instead. Not for a
      // narrowed view (a search, "Me" only, one strategy) — there "nothing matches" is the answer.
      if (nextPage === 1) {
        const plainView = !rows.length && who === "all" && kind === "all" && !search && !ruleFilter && !isDemoMode()
          && !(when === "pick" && !picked);
        if (!plainView) {
          setActivity(null);
        } else {
          const act = await httpClient.get<any>("history/activity", {
            marketplace_id: marketplaceId,
            ...(win.since != null ? { since: win.since } : {}),
            ...(win.until != null ? { until: win.until } : {}),
          }, true);
          if (!isLatest()) return;
          const a = act.status ? (act.data as any)?.data : null;
          setActivity(a
            ? { items: Array.isArray(a.items) ? a.items : [], hasActiveStrategy: Boolean(a.has_active_strategy) }
            : null);
        }
      }
    } else {
      DisplayNotification("error", "Could not load History", (res as any)?.message || "Please try again.");
      if (nextPage === 1) setItems([]);
    }
    setLoading(false);
    setLoadingMore(false);
  };

  useEffect(() => {
    void load(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [marketplaceId, who, when, search, picked, ruleFilter, order, kind]);

  // Suggests only the filters that are narrowing the list now (it used to say "Try Everyone and
  // All" with both already picked).
  const nothingMatches = (): string => {
    const tries = [
      who !== "all" && "“Everyone”",
      when !== "all" && "“All” dates",
      kind !== "all" && "“All types of change”",
      ruleFilter && "removing the strategy filter",
      search && "another search",
    ].filter(Boolean) as string[];
    return search
      ? `Nothing matches “${search}”. Try ${orList(tries)}.`
      : `Nothing matches. Try ${orList(tries)}.`;
  };

  // Rows grouped under Today / Yesterday / a date, keeping the newest-first order.
  const groups = useMemo(() => {
    const out: Array<{ heading: string; rows: HistoryItem[] }> = [];
    for (const it of items) {
      const heading = dayHeading(it.created_at);
      const last = out[out.length - 1];
      if (last && last.heading === heading) last.rows.push(it);
      else out.push({ heading, rows: [it] });
    }
    return out;
  }, [items]);

  return (
    <div className="container-fluid">
      <div className="card mb-5">
        <div className="card-header border-0 pt-6 flex-wrap gap-3">
          <div className="card-title flex-column align-items-start">
            <h2 className="fw-bold text-gray-900 mb-1">What changed in your ads</h2>
            <span className="text-muted fs-6">
              Every change, by you or by Bid Bison. Kept forever. Press <b>Undo</b> to take one back; a change that cannot be undone says why.
            </span>
          </div>
          {marketplaceList.length > 1 && (
            <div className="card-toolbar">
              <Select
                size="large"
                style={{ minWidth: 220 }}
                value={marketplaceId ?? undefined}
                onChange={(v) => setMarketplaceId(v)}
                options={GetMarketplaceList(marketplaceList)}
              />
            </div>
          )}
        </div>

        <div className="card-body pt-4">
          {ruleFilter && (
            <div className="mb-4">
              <Tag
                closable
                color="blue"
                className="fs-7 px-3 py-1"
                onClose={() => {
                  setRuleFilter(null);
                  try {
                    const url = new URL(window.location.href);
                    url.searchParams.delete("rule");
                    url.searchParams.delete("rule_name");
                    window.history.replaceState({}, "", url.toString());
                  } catch { /* ignore */ }
                }}
              >
                Only: {ruleFilter.name}
              </Tag>
            </div>
          )}
          <div className="d-flex flex-wrap gap-3 align-items-center mb-6">
            <Segmented size="large" options={WHO_OPTIONS} value={who} onChange={(v) => setWho(v as Who)} />
            <Select
              size="large"
              value={order}
              onChange={(v) => setOrder(v)}
              style={{ width: 150 }}
              aria-label="Sort changes"
              options={[
                { value: "newest", label: "Newest first" },
                { value: "oldest", label: "Oldest first" },
              ]}
            />
            <Segmented size="large" options={WHEN_OPTIONS} value={when} onChange={(v) => {
                setWhen(v as When);
                setPickerOpen(v === "pick");
              }}
            />
            {when === "pick" && (
              <DatePicker.RangePicker
                open={pickerOpen}
                onOpenChange={setPickerOpen}
                size="large"
                allowClear
                format="MMM D, YYYY"
                placeholder={["From", "To"]}
                value={picked}
                // Nothing has happened tomorrow yet.
                disabledDate={(d) => d.isAfter(dayjs(), "day")}
                onChange={(v) => setPicked(v && v[0] && v[1] ? [v[0], v[1]] : null)}
                presets={[
                  { label: "Yesterday", value: [dayjs().subtract(1, "day"), dayjs().subtract(1, "day")] },
                  { label: "Last week", value: [dayjs().subtract(1, "week").startOf("week"), dayjs().subtract(1, "week").endOf("week")] },
                  { label: "Last month", value: [dayjs().subtract(1, "month").startOf("month"), dayjs().subtract(1, "month").endOf("month")] },
                ]}
              />
            )}
            <Select
              size="large"
              value={kind}
              onChange={(v) => setKind(v)}
              style={{ width: 260 }}
              aria-label="Type of change"
              options={KIND_OPTIONS}
            />
            <Input.Search
              size="large"
              allowClear
              placeholder="Find a keyword or campaign"
              style={{ maxWidth: 320 }}
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>

          {loading ? (
            <Skeleton active paragraph={{ rows: 6 }} />
          ) : !items.length && activity ? (
            <AccountActivity items={activity.items} hasActiveStrategy={activity.hasActiveStrategy} />
          ) : !items.length ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <span className="fs-6">
                  {when === "pick" && !picked
                    ? "Pick a day above, for one day, click the same date twice."
                    : search || who !== "all" || when !== "all" || kind !== "all" || ruleFilter
                    ? nothingMatches()
                    : "Nothing has changed yet. When you or Bid Bison change your ads, it shows up here."}
                </span>
              }
            />
          ) : (
            <>
              {groups.map((g) => (
                <div key={g.heading} className="mb-6">
                  <div className="text-uppercase text-muted fw-bold fs-7 mb-3">{g.heading}</div>
                  <div className="border border-gray-300 rounded">
                    {g.rows.map((it, idx) => (
                      <ChangeRow
                        marketplaceId={marketplaceId}
                        key={it.id}
                        item={it}
                        currency={currency}
                        last={idx === g.rows.length - 1}
                        onUndo={() => setConfirming(it)}
                      />
                    ))}
                  </div>
                </div>
              ))}
              {hasMore && (
                <div className="text-center">
                  <Button size="large" loading={loadingMore} onClick={() => load(page + 1)}>
                    Show more
                  </Button>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {confirming && (
        <UndoModal
          item={confirming}
          marketplaceId={marketplaceId}
          currency={currency}
          onClose={() => setConfirming(null)}
          onDone={() => {
            setConfirming(null);
            // The undo is a new row at the top and the old row is now "Undone" — simplest to reload.
            void load(1);
          }}
        />
      )}
    </div>
  );
}

/** The "what did it do" line, with the AI check's verdict when there is one. */
function EffectLine({ item, currency }: { item: HistoryItem; currency: string }) {
  const text = effectLine(item.effect, currency);
  if (!text) return null;
  const vk = item.effect && !item.effect.too_soon ? verdictKey(item.effect) : null;
  const v = vk ? VERDICT_LOOK[vk] : null;
  return (
    <div className="fs-7 mt-1 text-gray-700 d-flex flex-wrap gap-2 align-items-center">
      <span>📊 {text}</span>
      {v && (
        <Tooltip title={item.effect?.reason || undefined}>
          <Tag color={v.color} bordered={false} className="m-0">{v.label}</Tag>
        </Tooltip>
      )}
    </div>
  );
}

/**
 * "View older changes": every earlier change of the same thing and kind, newest first, each
 * with what it did. Read only; only the newest change (the card above) can be undone.
 */
function OlderChanges({ item, marketplaceId, currency }: { item: HistoryItem; marketplaceId: string | null; currency: string }) {
  const [rows, setRows] = useState<HistoryItem[] | null>(null);
  useEffect(() => {
    if (!marketplaceId || !item.entity_id) return;
    let live = true;
    (async () => {
      const res = await httpClient.get<any>("history/group", {
        marketplace_id: marketplaceId, entity_type: item.entity_type, entity_id: item.entity_id, field: item.field,
      }, true);
      const list: HistoryItem[] = res.status ? ((res.data as any)?.data?.items ?? []) : [];
      if (live) setRows(list.filter((r) => r.id !== item.id));
    })();
    return () => { live = false; };
  }, [item.id, marketplaceId]);

  if (rows == null) return <div className="ms-15 mt-2"><Skeleton active paragraph={{ rows: 2 }} title={false} /></div>;
  if (!rows.length) return <div className="ms-15 mt-2 text-muted fs-7">No older changes.</div>;
  return (
    <div className="ms-md-15 mt-3 border-start border-2 border-gray-300 ps-4">
      {rows.map((r) => {
        const d = describe(r, currency);
        return (
          <div key={r.id} className="py-2" style={r.status === "undone" ? { opacity: 0.6 } : undefined}>
            <div className="fs-7 fw-semibold text-gray-900">
              {d.title}
              {d.fromTo && <span className="ms-2 text-nowrap text-muted">{d.fromTo.from} → <b className="text-gray-800">{d.fromTo.to}</b></span>}
              {r.status === "undone" && <Tag bordered={false} className="ms-2">Undone</Tag>}
            </div>
            <div className="text-muted fs-8">
              {d.who} · {new Date(r.created_at * 1000).toLocaleString(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}
            </div>
            <EffectLine item={r} currency={currency} />
          </div>
        );
      })}
    </div>
  );
}

function ChangeRow({
  item, currency, last, onUndo, marketplaceId,
}: { item: HistoryItem; currency: string; last: boolean; onUndo: () => void; marketplaceId: string | null }) {
  const [showOlder, setShowOlder] = useState(false);
  const d = describe(item, currency);
  const look = KIND_LOOK[d.kind];
  const undone = item.status === "undone";
  const where = item.entity_type !== "campaign" && item.campaign_name ? item.campaign_name : null;

  return (
    <div
      className={`d-flex flex-wrap align-items-center gap-4 px-4 py-4 ${last ? "" : "border-bottom border-gray-300"}`}
      style={undone ? { opacity: 0.6 } : undefined}
    >
      <div className="symbol symbol-45px flex-shrink-0">
        <span className={`symbol-label bg-light-${look.tone} text-${look.tone} fs-2`}>{look.icon}</span>
      </div>

      <div className="flex-grow-1" style={{ minWidth: 220 }}>
        <div className="fs-6 fw-semibold text-gray-900">
          {d.title}
          {d.fromTo && (
            <span className="ms-2 text-nowrap">
              <span className="text-muted">{d.fromTo.from}</span>
              <span className="mx-2 text-muted">→</span>
              <span className={`fw-bold text-${look.tone}`}>{d.fromTo.to}</span>
            </span>
          )}
        </div>
        <div className="text-muted fs-7 mt-1 d-flex flex-wrap gap-2 align-items-center">
          <span>{d.byYou ? <UserOutlined /> : <RobotOutlined />} {d.who}</span>
          <span>·</span>
          <span>{timeOf(item.created_at)}</span>
          {where && (<><span>·</span><span>{where}</span></>)}
        </div>
        <EffectLine item={item} currency={currency} />
        {(item.older_count ?? 0) > 0 && (
          <Button type="link" size="small" className="px-0 mt-1" onClick={() => setShowOlder((v) => !v)}>
            {showOlder ? "Hide older changes" : `View older changes (${item.older_count})`}
          </Button>
        )}
      </div>

      <div className="flex-shrink-0 ms-auto">
        {undone ? (
          <Tag color="default" bordered={false} className="fs-7 px-3 py-1">
            <CheckCircleFilled className="me-1" /> Undone
          </Tag>
        ) : item.can_undo ? (
          <Button size="large" icon={<UndoOutlined />} onClick={onUndo}>Undo</Button>
        ) : (
          <Tooltip title={item.cant_undo_reason}>
            <span className="text-muted fs-7" style={{ cursor: "help" }}>
              Can't undo <InfoCircleOutlined />
            </span>
          </Tooltip>
        )}
      </div>
      {showOlder && (
        <div className="w-100">
          <OlderChanges item={item} marketplaceId={marketplaceId} currency={currency} />
        </div>
      )}
    </div>
  );
}
