import { Button, Empty, Input, Modal, Segmented, Select, Skeleton, Tag, Tooltip } from "antd";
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
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { httpClient } from "../../../core/api/httpClient";
import { isDemoMode } from "../../../core/demo/demo-mode";
import { GlobalContext } from "../../../commonContext";
import {
  DisplayNotification,
  GetMarketplaceDropdown,
  GetMarketplaceList,
  getPreferredMarketplaceId,
} from "../../../config";
import { DEMO_MARKETPLACE } from "../autopilot/lib/demo";
import { dayHeading, describe, undoQuestion, type ChangeKind, type HistoryItem } from "./lib/describe";

/**
 * History — every change to the seller's ads, newest first, with one Undo per change.
 *
 * Written for someone who has never run an ad. So: one sentence per change, a big coloured
 * icon that says up / down / paused / added at a glance, three "who" choices and four "when"
 * choices, and nothing else. No tables, no columns, no jargon.
 *
 * Undo asks one question ("Put the bid back to $0.50?") and does it. When a change cannot be
 * undone, the row says why in a tooltip instead of showing a button that would only fail.
 */

type Who = "all" | "you" | "auto";
type When = "today" | "7d" | "30d" | "all";

const WHO_OPTIONS = [
  { label: "Everyone", value: "all" },
  { label: "Me", value: "you" },
  { label: "Bid Bison", value: "auto" },
];

const WHEN_OPTIONS = [
  { label: "Today", value: "today" },
  { label: "7 days", value: "7d" },
  { label: "30 days", value: "30d" },
  { label: "All", value: "all" },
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

/** Unix seconds for the start of a "when" window, in the seller's own time zone. */
function sinceOf(when: When): number | null {
  const now = new Date();
  if (when === "all") return null;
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
  const [who, setWho] = useState<Who>("all");
  const [when, setWhen] = useState<When>("30d");
  const [searchInput, setSearchInput] = useState("");
  const [search, setSearch] = useState("");

  const [items, setItems] = useState<HistoryItem[]>([]);
  const [currency, setCurrency] = useState("$");
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);

  const [confirming, setConfirming] = useState<HistoryItem | null>(null);
  const [undoing, setUndoing] = useState(false);

  // Responses can come back out of order when the seller clicks quickly; only the newest
  // request is allowed to fill the list.
  const requestSeq = useRef(0);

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
    const seq = ++requestSeq.current;
    if (nextPage === 1) setLoading(true); else setLoadingMore(true);

    const res = await httpClient.get<any>("history", {
      marketplace_id: marketplaceId,
      who,
      ...(sinceOf(when) != null ? { since: sinceOf(when) } : {}),
      ...(search ? { q: search } : {}),
      page: nextPage,
    }, true);

    if (seq !== requestSeq.current) return;
    if (res.status) {
      const data = (res.data as any)?.data ?? {};
      const rows: HistoryItem[] = Array.isArray(data.items) ? data.items : [];
      setItems((prev) => (nextPage === 1 ? rows : [...prev, ...rows]));
      setHasMore(Boolean(data.has_more));
      setCurrency(data.currency || "$");
      setPage(nextPage);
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
  }, [marketplaceId, who, when, search]);

  const doUndo = async () => {
    if (!confirming || !marketplaceId) return;
    setUndoing(true);
    const res = await httpClient.post<any>(`history/${confirming.id}/undo`, { marketplace_id: marketplaceId }, true);
    setUndoing(false);
    if (res.status) {
      DisplayNotification("success", "Done!", (res.data as any)?.message || (res as any)?.message || "It has been put back.");
      setConfirming(null);
      // The undo is a new row at the top and the old row is now "Undone" — simplest to reload.
      void load(1);
    } else {
      DisplayNotification("error", "Could not undo", (res as any)?.message || "Please try again.");
    }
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

  const question = confirming ? undoQuestion(confirming, currency) : null;

  return (
    <div className="container-fluid">
      <div className="card mb-5">
        <div className="card-header border-0 pt-6 flex-wrap gap-3">
          <div className="card-title flex-column align-items-start">
            <h2 className="fw-bold text-gray-900 mb-1">What changed in your ads</h2>
            <span className="text-muted fs-6">
              Every change, by you or by Bid Bison. Kept forever. Press <b>Undo</b> to take one back.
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
          <div className="d-flex flex-wrap gap-3 align-items-center mb-6">
            <Segmented size="large" options={WHO_OPTIONS} value={who} onChange={(v) => setWho(v as Who)} />
            <Segmented size="large" options={WHEN_OPTIONS} value={when} onChange={(v) => setWhen(v as When)} />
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
          ) : !items.length ? (
            <Empty
              image={Empty.PRESENTED_IMAGE_SIMPLE}
              description={
                <span className="fs-6">
                  {search || who !== "all" || when !== "all"
                    ? "Nothing matches. Try “Everyone” and “All”."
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

      <Modal
        open={!!confirming}
        title={null}
        onCancel={() => !undoing && setConfirming(null)}
        footer={null}
        centered
        width={420}
      >
        {confirming && question && (
          <div className="text-center pt-4">
            <div className="fs-1 text-primary mb-3"><UndoOutlined /></div>
            <div className="fs-3 fw-bold text-gray-900 mb-2">{question.question}</div>
            <div className="text-muted fs-6 mb-2">{describe(confirming, currency).title}</div>
            {question.warning && <div className="text-warning fs-7 mb-2">{question.warning}</div>}
            <div className="d-flex justify-content-center gap-3 mt-6">
              <Button size="large" onClick={() => setConfirming(null)} disabled={undoing}>No</Button>
              <Button size="large" type="primary" loading={undoing} onClick={doUndo}>
                Yes, put it back
              </Button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  );
}

function ChangeRow({
  item, currency, last, onUndo,
}: { item: HistoryItem; currency: string; last: boolean; onUndo: () => void }) {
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
    </div>
  );
}
