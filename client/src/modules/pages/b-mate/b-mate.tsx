import { Button, Checkbox, Dropdown, Empty, Input, Modal, Select, Tag, Tooltip } from "antd";
import { ArrowRightOutlined, ArrowUpOutlined, CheckOutlined, PushpinFilled, CloseOutlined, DeleteOutlined, DownloadOutlined, LoadingOutlined, MenuFoldOutlined, MenuUnfoldOutlined, MoreOutlined, PlusOutlined, QuestionCircleOutlined, RobotOutlined, UserOutlined } from "@ant-design/icons";
import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from "react";
import { Link, Navigate } from "react-router-dom";
import { httpClient } from "../../../core/api/httpClient";
import { API_BASE_URL } from "../../../core/api/endpointConfig";
import { getAuthToken } from "../../../core/auth/tokenStorage";
import { isAdminSession } from "../../../core/auth/adminSession";
import BetaBadge from "../../../component/beta-badge";
import ProductMultiSelect, { type PickerProduct } from "../../../component/product-multi-select";
import { DisplayNotification } from "../../../config";
import { isFinished, progressLine, useTaskPolling, type BmateTask } from "./task-progress";
import { SmallChangesSwitch } from "./small-changes-setting";

/**
 * B Mate, the admin-only AI assistant for the seller account being viewed.
 *
 * Shown only when an admin is inside a seller's account through "Login as user" (the sidebar
 * hides it otherwise, and the API refuses anyone else). Pick a marketplace, then ask in plain
 * words: "How are sales this month?",
 * "Which keywords waste money?", "Raise bids on my best keywords", "Build a campaign for
 * these products". B Mate looks things up in the account and asks follow-up questions
 * before proposing anything.
 *
 * Nothing changes on Amazon from the chat itself. Every change B Mate proposes appears as
 * a card with Confirm / Cancel, and only Confirm runs it.
 */

interface Market { marketplace_id: string; name: string | null; currency: string }
interface Msg {
  id: number; role: "user" | "assistant"; content: string; created_at: number;
  /** The app pages that show the details behind this answer. */
  links?: Array<{ path: string; label: string }>;
}
interface Action {
  id: number; tool: string; summary: string; status: string; result: unknown; created_at: number;
  /** Only on a question: its clickable options. */
  args?: { options?: Array<{ label: string; description: string | null }>; multi_select?: boolean; source?: "catalog" | "advertised" } | null;
}
interface Conv { id: number; title: string | null; marketplace_id: string; updated_at: number }
/** The account at a glance shown in an empty chat. */
interface Summary {
  stats: Array<{ label: string; value: string; note?: string; tone?: "good" | "bad" | "neutral" }>;
  status: string[];
  suggestions: string[];
}
/** How the chat is using the model, for the line under the chat box. */
interface Usage {
  context_window: number;
  context_used_pct: number | null;
  total_tokens: number;
  last: { seconds: number; input_tokens: number; output_tokens: number; context_tokens: number | null; ai_calls: number | null } | null;
}

const SUGGESTIONS = [
  "How is this account doing this month?",
  "Which campaigns waste the most money?",
  "Show search terms that spend without selling",
  "Which keywords should get a higher bid?",
  "Build a new campaign for the best-selling product",
];

const STATUS_LOOK: Record<string, { color: string; label: string }> = {
  pending: { color: "orange", label: "Waiting for you" },
  running: { color: "blue", label: "Running" },
  done: { color: "green", label: "Done" },
  failed: { color: "red", label: "Failed" },
  // Amazon gave no clear answer, or the run was interrupted: it may or may not have happened.
  uncertain: { color: "gold", label: "Check on Amazon" },
  cancelled: { color: "default", label: "Cancelled" },
};

/**
 * Sends a message through the streaming endpoint: calls onStep with each progress line and
 * resolves with the finished conversation, or the error message. Null when the stream could
 * not be opened at all (the caller then uses the plain request).
 */
async function chatStream(
  body: Record<string, unknown>,
  onStep: (step: string) => void,
): Promise<{ data: any } | { error: string } | null> {
  const { token } = getAuthToken();
  const res = await fetch(`${API_BASE_URL}bmate/chat/stream`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify(body),
  });
  if (!res.ok || !res.body) return null;
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let cut: number;
    while ((cut = buffer.indexOf("\n\n")) >= 0) {
      const chunk = buffer.slice(0, cut);
      buffer = buffer.slice(cut + 2);
      const event = /^event: (.*)$/m.exec(chunk)?.[1]?.trim();
      const raw = /^data: (.*)$/m.exec(chunk)?.[1];
      if (!event || raw == null) continue;
      let data: any = null;
      try { data = JSON.parse(raw); } catch { continue; }
      if (event === "step" && data?.text) onStep(String(data.text));
      if (event === "done") return { data };
      if (event === "error") return { error: String(data?.message || "Something went wrong.") };
    }
  }
  return { error: "The answer was interrupted. Please try again." };
}

/**
 * Downloads an Excel file B Mate prepared, from the app's own report-export endpoint. It is a
 * header-authenticated GET, so it is fetched with the session token rather than opened as a link.
 */
async function downloadExport(a: Action, marketplaceId: string): Promise<void> {
  const args = (a.args ?? {}) as { slug?: string; start_date?: string | null; end_date?: string | null; filename?: string };
  if (!args.slug) return;
  const q = new URLSearchParams({ marketplace_id: marketplaceId });
  if (args.start_date) q.set("start_date", args.start_date);
  if (args.end_date) q.set("end_date", args.end_date);
  const { token } = getAuthToken();
  try {
    const res = await fetch(`${API_BASE_URL}${args.slug}?${q.toString()}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) {
      const body = await res.json().catch(() => null);
      DisplayNotification("error", "B Mate", body?.message || "The file could not be downloaded.");
      return;
    }
    const url = URL.createObjectURL(await res.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = args.filename || "report.xlsx";
    link.click();
    URL.revokeObjectURL(url);
  } catch {
    DisplayNotification("error", "B Mate", "The file could not be downloaded.");
  }
}

/** A small change B Mate ran straight away, without Confirm. */
const ranAutomatically = (a: Action): boolean => (a.result as { auto?: boolean } | null)?.auto === true;

/** The seller whose account the admin is inside. */
function currentAccountName(): string {
  try {
    const u = JSON.parse(localStorage.getItem("user_data") || "{}");
    return String(u?.seller_name || u?.name || "this account");
  } catch {
    return "this account";
  }
}

/** Plain text with **bold**, bullet lines kept, and markdown tables shown as real tables that wrap. */
function RichText({ text }: { text: string }) {
  const lines = text.replace(/[—–]/g, "-").split("\n");
  const bold = (s: string): ReactNode[] =>
    s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith("**") && part.endsWith("**") ? <b key={i}>{part.slice(2, -2)}</b> : <Fragment key={i}>{part}</Fragment>);
  const cells = (l: string): string[] => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
  const isRule = (l: string): boolean => /^\s*\|?[\s:|-]+\|?\s*$/.test(l) && l.includes("-");

  // Consecutive "| a | b |" lines form one table.
  const blocks: Array<{ table: string[][] } | { line: string }> = [];
  for (const l of lines) {
    if (l.trim().startsWith("|")) {
      if (isRule(l)) continue;
      const last = blocks[blocks.length - 1];
      if (last && "table" in last) last.table.push(cells(l));
      else blocks.push({ table: [cells(l)] });
    } else {
      blocks.push({ line: l });
    }
  }

  return (
    <div style={{ overflowWrap: "anywhere", wordBreak: "break-word" }}>
      {blocks.map((b, i) => "table" in b ? (
        <table key={i} className="table table-sm table-row-bordered my-2 fs-7" style={{ width: "100%", tableLayout: "auto" }}>
          <thead>
            <tr className="fw-bold text-gray-700">{b.table[0]!.map((c, k) => <th key={k} className="py-1 px-2">{bold(c)}</th>)}</tr>
          </thead>
          <tbody>
            {b.table.slice(1).map((r, n) => (
              <tr key={n}>{r.map((c, k) => <td key={k} className="py-1 px-2">{bold(c)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      ) : (
        <div key={i} style={{ whiteSpace: "pre-wrap", minHeight: b.line.trim() ? undefined : 8 }}>
          {bold(b.line.replace(/^#{1,4}\s*/, ""))}
        </div>
      ))}
    </div>
  );
}

/**
 * The height that fills the window from this element's top to the bottom of the screen, like
 * the other pages (the footer sits below, as it does under a long page). Recomputed on resize;
 * banners above the page change where it starts, so it is measured rather than fixed.
 */
function useFitHeight(ref: RefObject<HTMLDivElement>): number {
  const [h, setH] = useState(() => (typeof window === "undefined" ? 640 : window.innerHeight - 170));
  useLayoutEffect(() => {
    const fit = () => {
      const el = ref.current;
      if (!el) return;
      const top = el.getBoundingClientRect().top + window.scrollY;
      setH(Math.max(420, Math.floor(window.innerHeight - top - 16)));
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [ref]);
  return h;
}

export default function BMate() {
  // Opened by URL outside an admin's "Login as user" session (e.g. an agency in its client):
  // nothing to show, and the API would refuse anyway.
  if (!isAdminSession()) return <Navigate to="/dashboard" replace />;
  return <BMateChat />;
}

function BMateChat() {
  const account = { name: currentAccountName() };
  const [markets, setMarkets] = useState<Market[]>([]);
  const [marketId, setMarketId] = useState<string | null>(null);
  const [convs, setConvs] = useState<Conv[]>([]);
  const [convId, setConvId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const [usage, setUsage] = useState<Usage | null>(null);
  const [summary, setSummary] = useState<Summary | null>(null);
  // Background tasks of this chat (e.g. a performance analysis), as the server last reported them.
  const [chatTasks, setChatTasks] = useState<BmateTask[]>([]);
  // What B Mate is doing right now, streamed from the server while it works.
  const [step, setStep] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [deciding, setDeciding] = useState<number | null>(null);
  // Always open; only the admin collapses it.
  const [showChats, setShowChats] = useState(true);
  const bottom = useRef<HTMLDivElement>(null);
  const root = useRef<HTMLDivElement>(null);
  const height = useFitHeight(root);

  const loadConversations = async () => {
    const res = await httpClient.get<any>("bmate/conversations", {}, true);
    setConvs(res.status ? ((res.data as any)?.data ?? []) : []);
  };

  useEffect(() => {
    (async () => {
      const res = await httpClient.get<any>("bmate/marketplaces", {}, true);
      const list: Market[] = res.status ? ((res.data as any)?.data ?? []) : [];
      setMarkets(list);
      setMarketId(list[0]?.marketplace_id ?? null);
      if (!res.status) DisplayNotification("error", "B Mate", (res as any)?.message || "Could not load this account.");
      void loadConversations();
    })();
  }, []);

  // ?prompt=... (the "products with no campaign" popup): sent once, as a new chat, as soon as
  // the account's marketplace is known. B Mate then builds the campaign card as usual.
  const promptSent = useRef(false);
  useEffect(() => {
    if (!marketId || promptSent.current) return;
    const params = new URLSearchParams(window.location.search);
    const prompt = (params.get("prompt") || "").trim();
    if (!prompt) return;
    promptSent.current = true;
    window.history.replaceState(null, "", window.location.pathname);
    void send(prompt);
  }, [marketId]);

  // The account at a glance for an empty chat, from the app's own numbers (no AI call).
  useEffect(() => {
    if (!marketId) return;
    let cancelled = false;
    setSummary(null);
    httpClient.get<any>(`bmate/summary?marketplace_id=${marketId}`, {}, true).then((res) => {
      if (!cancelled && res.status) setSummary((res as any).data?.data ?? null);
    });
    return () => { cancelled = true; };
  }, [marketId]);

  const applyConversation = (data: any) => {
    setConvId(Number(data?.conversation?.id) || null);
    setMessages(data?.messages ?? []);
    setActions(data?.actions ?? []);
    setUsage(data?.usage ?? null);
    setChatTasks(data?.tasks ?? []);
  };

  const openConversation = async (id: number) => {
    const res = await httpClient.get<any>(`bmate/conversations/${id}`, {}, true);
    if (res.status) {
      const data = (res.data as any)?.data;
      applyConversation(data);
      if (data?.conversation?.marketplace_id) setMarketId(String(data.conversation.marketplace_id));
    }
  };

  // A finished task posts its result (and any card) in the chat: reload it once to show them.
  const tasks = useTaskPolling(chatTasks, () => { if (convId) void openConversation(convId); });
  const dayAgo = Date.now() / 1000 - 86_400;
  const shownTasks = tasks.filter((t) => !isFinished(t.status) || (t.status !== "done" && (t.finished_at ?? 0) > dayAgo));

  const send = async (message?: string) => {
    const m = (message ?? text).trim();
    if (!m || !marketId || sending) return;
    setSending(true);
    setText("");
    // Shown straight away; replaced by the stored conversation when the answer arrives.
    setMessages((prev) => [...prev, { id: -Date.now(), role: "user", content: m, created_at: Math.floor(Date.now() / 1000) }]);
    setStep(null);
    const body = { conversation_id: convId, marketplace_id: marketId, message: m };
    // Live progress first; the plain request is the fallback when streaming is not possible.
    const streamed = await chatStream(body, setStep).catch(() => null);
    if (streamed && "data" in streamed) {
      setSending(false);
      applyConversation(streamed.data);
      void loadConversations();
      return;
    }
    if (streamed && "error" in streamed) {
      setSending(false);
      DisplayNotification("error", "B Mate", streamed.error);
      // The message may have been stored before the failure; show the chat as it is now.
      if (convId) void openConversation(convId);
      return;
    }
    const res = await httpClient.post<any>("bmate/chat", body, true);
    setSending(false);
    if (res.status) {
      applyConversation((res.data as any)?.data);
      void loadConversations();
    } else {
      DisplayNotification("error", "B Mate", (res as any)?.message || "Something went wrong.");
    }
  };

  const decide = async (a: Action, approve: boolean) => {
    setDeciding(a.id);
    const res = await httpClient.post<any>(`bmate/actions/${a.id}/${approve ? "confirm" : "cancel"}`, {}, true);
    setDeciding(null);
    DisplayNotification(res.status ? "success" : "error", "B Mate", (res as any)?.data?.message || (res as any)?.message || "");
    if (convId) void openConversation(convId);
  };

  // Messages and change cards in one timeline, in the order they happened.
  const timeline = useMemo(() => {
    const items: Array<{ at: number; key: string; node: "msg" | "action"; msg?: Msg; action?: Action }> = [
      ...messages.map((m) => ({ at: m.created_at, key: `m${m.id}`, node: "msg" as const, msg: m })),
      ...actions.map((a) => ({ at: a.created_at + 0.5, key: `a${a.id}`, node: "action" as const, action: a })),
    ];
    return items.sort((x, y) => x.at - y.at);
  }, [messages, actions]);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: "smooth" }); }, [timeline.length, sending]);

  const market = markets.find((m) => m.marketplace_id === marketId);

  const newChat = () => { setConvId(null); setMessages([]); setActions([]); setUsage(null); setChatTasks([]); };

  // Removed from the list for everyone; the turns stay on the server for audit, and a change
  // still waiting in the chat is cancelled.
  const deleteChat = (c: Conv) => {
    Modal.confirm({
      title: "Delete this chat?",
      content: `"${c.title || "Chat"}" will be removed from the list. Any change still waiting in it is cancelled.`,
      okText: "Delete",
      okButtonProps: { danger: true },
      onOk: async () => {
        const res = await httpClient.delete<any>(`bmate/conversations/${c.id}`, true);
        if (!res.status) {
          DisplayNotification("error", "B Mate", (res as any)?.message || "The chat could not be deleted.");
          return;
        }
        setConvs((prev) => prev.filter((x) => x.id !== c.id));
        if (c.id === convId) newChat();
      },
    });
  };

  return (
    <div ref={root} className="container-fluid" style={{ height, minHeight: 420, overflowX: "hidden" }}>
      <div className="d-flex gap-4 h-100">
        {showChats && (
          <div className="card flex-shrink-0 h-100" style={{ width: 260 }}>
            <div className="card-body d-flex flex-column p-4" style={{ minHeight: 0 }}>
              <Button type="primary" ghost block icon={<PlusOutlined />} onClick={newChat}>New chat</Button>
              <div className="fw-semibold text-muted fs-8 text-uppercase mt-5 mb-1">Marketplace</div>
              <Select
                style={{ width: "100%" }}
                value={marketId ?? undefined}
                onChange={(v) => { setMarketId(v); newChat(); }}
                options={markets.map((m) => ({ value: m.marketplace_id, label: `${m.name ?? m.marketplace_id} (${m.currency})` }))}
                notFoundContent="No connected marketplace"
              />
              <div className="fw-semibold text-muted fs-8 text-uppercase mt-5 mb-2">Earlier chats</div>
              <div className="flex-grow-1 overflow-auto" style={{ minHeight: 0 }}>
                {convs.length ? convs.map((c) => (
                  <div
                    key={c.id}
                    role="button"
                    onClick={() => void openConversation(c.id)}
                    className={`d-flex align-items-start rounded ps-3 pe-1 py-2 mb-1 fs-7 ${c.id === convId ? "bg-light-primary text-primary" : "bg-hover-light"}`}
                    style={{ cursor: "pointer" }}
                  >
                    <div className="flex-grow-1" style={{ minWidth: 0 }}>
                      <div className="text-truncate">{c.title || "Chat"}</div>
                      <div className="text-muted fs-8">{new Date(c.updated_at * 1000).toLocaleString()}</div>
                    </div>
                    <Dropdown
                      trigger={["click"]}
                      placement="bottomRight"
                      menu={{
                        items: [{ key: "delete", danger: true, icon: <DeleteOutlined />, label: "Delete" }],
                        onClick: ({ key, domEvent }) => { domEvent.stopPropagation(); if (key === "delete") deleteChat(c); },
                      }}
                    >
                      <Button
                        type="text"
                        size="small"
                        aria-label="Chat options"
                        icon={<MoreOutlined />}
                        onClick={(e) => e.stopPropagation()}
                      />
                    </Dropdown>
                  </div>
                )) : <div className="text-muted fs-8">None yet.</div>}
              </div>
            </div>
          </div>
        )}

        <div className="card flex-grow-1 h-100" style={{ minWidth: 0 }}>
          <div className="card-header border-0 d-flex align-items-center gap-2 flex-nowrap" style={{ minHeight: 56 }}>
            <Tooltip title={showChats ? "Hide chats" : "Show chats"}>
              <Button type="text" icon={showChats ? <MenuFoldOutlined /> : <MenuUnfoldOutlined />} onClick={() => setShowChats((v) => !v)} />
            </Tooltip>
            <div className="fw-bold fs-5 text-truncate">
              <RobotOutlined className="me-2 text-primary" />B Mate<BetaBadge />
              <span className="text-muted fw-normal fs-7 ms-2">for {account.name}{market ? ` · ${market.name}` : ""}</span>
            </div>
            {!showChats && <Button className="ms-auto" icon={<PlusOutlined />} onClick={newChat}>New chat</Button>}
          </div>

          <div className="card-body d-flex flex-column pt-0" style={{ minHeight: 0 }}>
            <PinnedBar
              actions={actions}
              deciding={deciding}
              busy={sending}
              onDecide={(a, approve) => void decide(a, approve)}
            />
            {shownTasks.map((t) => <TaskProgressCard key={t.id} task={t} />)}
            <div className="flex-grow-1 pe-2" style={{ minHeight: 0, overflowY: "auto", overflowX: "hidden" }}>
              <div style={{ maxWidth: 1100, margin: "0 auto" }}>
                {!marketId ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="This account has no connected marketplace yet." />
                ) : !timeline.length && !sending ? (
                  <div className="text-center py-15">
                    <RobotOutlined className="text-primary" style={{ fontSize: 44 }} />
                    <div className="fs-3 fw-bold mt-3">Hi, I am B Mate.</div>
                    <div className="text-muted mb-6">Ask me anything about {account.name}, or tell me what to change.</div>
                    <AccountSummary summary={summary} />
                    <div className="d-flex flex-wrap gap-2 justify-content-center">
                      {(summary?.suggestions?.length ? summary.suggestions : SUGGESTIONS).map((s) => <Button key={s} onClick={() => void send(s)}>{s}</Button>)}
                    </div>
                  </div>
                ) : (
                  timeline.map((t) => t.node === "msg" ? (
                    <div key={t.key} className={`d-flex mb-4 ${t.msg!.role === "user" ? "justify-content-end" : ""}`}>
                      <div
                        className={`rounded px-4 py-3 fs-6 ${t.msg!.role === "user" ? "bg-primary text-white" : "bg-light text-gray-900"}`}
                        style={{ maxWidth: "85%", minWidth: 0, overflowWrap: "anywhere" }}
                      >
                        <div className={`fs-8 mb-1 ${t.msg!.role === "user" ? "text-white opacity-75" : "text-muted"}`}>
                          {t.msg!.role === "user" ? <><UserOutlined /> You</> : <><RobotOutlined /> B Mate</>}
                        </div>
                        <RichText text={t.msg!.content} />
                        {t.msg!.role === "assistant" && !!t.msg!.links?.length && (
                          <div className="d-flex flex-wrap gap-2 mt-3">
                            {t.msg!.links.map((l) => (
                              <Link key={l.path} to={l.path}>
                                <Button size="small" type="primary" ghost icon={<ArrowRightOutlined />} iconPosition="end">
                                  See the details on the {l.label} page
                                </Button>
                              </Link>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div key={t.key} id={`bmate-action-${t.action!.id}`}>
                  {t.action!.tool === "pick_products" ? (
                    <ProductPickCard
                      key={t.key}
                      action={t.action!}
                      marketId={marketId}
                      active={t.action!.status === "question" && !sending}
                      onAnswer={(answer) => void send(answer)}
                    />
                  ) : t.action!.tool === "ask_admin" ? (
                    <QuestionCard
                      key={t.key}
                      action={t.action!}
                      // Only the newest open question takes clicks; older ones are history.
                      active={t.action!.status === "question" && !sending}
                      onAnswer={(answer) => void send(answer)}
                    />
                  ) : (
                    <ActionCard
                      key={t.key}
                      action={t.action!}
                      marketId={marketId}
                      deciding={deciding === t.action!.id}
                      onDecide={(approve) => void decide(t.action!, approve)}
                    />
                  )}
                    </div>
                  ))
                )}
                {sending && <ThinkingIndicator step={step} />}
                <div ref={bottom} />
              </div>
            </div>

            <div className="w-100 mt-3" style={{ maxWidth: 1100, margin: "0 auto" }}>
              <div className="border rounded-3 px-3 py-2 d-flex align-items-end gap-2" style={{ background: "var(--bs-body-bg, #fff)" }}>
                <Input.TextArea
                  variant="borderless"
                  autoSize={{ minRows: 1, maxRows: 6 }}
                  placeholder="Ask about this account or say what to change"
                  disabled={!marketId}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onPressEnter={(e) => { if (!e.shiftKey) { e.preventDefault(); void send(); } }}
                  style={{ padding: "6px 0" }}
                />
                <Tooltip title={sending ? "B Mate is answering" : "Send (Enter)"}>
                  <Button
                    type="primary"
                    aria-label="Send"
                    icon={sending ? <LoadingOutlined /> : <ArrowUpOutlined />}
                    disabled={!marketId || (!sending && !text.trim())}
                    onClick={() => void send()}
                    style={{ width: 36, height: 36, minWidth: 36, padding: 0, borderRadius: 8, flexShrink: 0 }}
                  />
                </Tooltip>
              </div>
              <UsageLine usage={usage} />
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const THINKING_WORDS = [
  "Thinking", "Pondering", "Crunching", "Mulling", "Brewing", "Digging", "Sifting", "Tallying",
  "Reckoning", "Noodling", "Percolating", "Cooking", "Untangling", "Weighing", "Scanning", "Puzzling",
  "Calculating", "Simmering", "Combing", "Musing",
];

/**
 * Shown while B Mate works, like Claude: a small star that turns and pulses, a playful word that
 * changes every couple of seconds, and the seconds so far.
 */
function ThinkingIndicator({ step }: { step?: string | null }) {
  const pick = (not?: string) => {
    const pool = THINKING_WORDS.filter((w) => w !== not);
    return pool[Math.floor(Math.random() * pool.length)]!;
  };
  const [word, setWord] = useState(() => pick());
  const [seconds, setSeconds] = useState(0);
  useEffect(() => {
    const words = window.setInterval(() => setWord((w) => pick(w)), 2400);
    const clock = window.setInterval(() => setSeconds((n) => n + 1), 1000);
    return () => { window.clearInterval(words); window.clearInterval(clock); };
  }, []);
  return (
    <div className="d-flex align-items-center gap-2 mb-4" aria-live="polite">
      <style>{`
        @keyframes bmate-spark { 0% { transform: rotate(0deg) scale(1); opacity: .75 } 50% { transform: rotate(180deg) scale(1.25); opacity: 1 } 100% { transform: rotate(360deg) scale(1); opacity: .75 } }
        @keyframes bmate-word { from { opacity: 0; transform: translateY(3px) } to { opacity: 1; transform: none } }
        .bmate-spark { display: inline-block; color: #e8743b; font-size: 18px; line-height: 1; animation: bmate-spark 1.6s ease-in-out infinite; }
        .bmate-word { animation: bmate-word .3s ease-out; }
      `}</style>
      <span className="bmate-spark" aria-hidden="true">✻</span>
      <span key={word} className="bmate-word fw-semibold" style={{ color: "#e8743b" }}>{word}…</span>
      <span className="text-muted fs-8">{seconds}s</span>
      {step && <span key={step} className="bmate-word text-muted fs-7 text-truncate" style={{ minWidth: 0 }}>· {step}</span>}
    </div>
  );
}

const tokens = (n: number): string => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(n));

/** Shown instead of the underlying AI model's name. */
const BMATE_VERSION = "B-Mate 0.1";

/**
 * Under the chat box, like the Claude VS Code extension: B Mate's version, how full its context is,
 * and what the last answer took (time and tokens), plus the whole chat's tokens.
 */
function UsageLine({ usage }: { usage: Usage | null }) {
  const pct = usage?.context_used_pct ?? 0;
  const tone = pct >= 80 ? "#f1416c" : pct >= 50 ? "#ffc700" : "#50cd89";
  return (
    <div className="d-flex align-items-center flex-wrap gap-3 text-muted fs-8 mt-2 px-1">
      <span className="d-inline-flex align-items-center gap-1"><RobotOutlined /> {BMATE_VERSION}</span>
      <SmallChangesSwitch />
      <Tooltip title={usage?.last?.context_tokens != null
        ? `${usage.last.context_tokens.toLocaleString("en-GB")} of ${usage.context_window.toLocaleString("en-GB")} tokens of context used by the last answer (${usage.context_used_pct}%)`
        : "How much of the model's memory this chat uses"}>
        <span className="d-inline-flex align-items-center gap-2">
          <span style={{ width: 56, height: 5, borderRadius: 3, background: "var(--bs-gray-300, #e4e6ef)", overflow: "hidden", display: "inline-block" }}>
            <span style={{ width: `${Math.max(pct, usage?.last ? 2 : 0)}%`, height: "100%", background: tone, display: "block" }} />
          </span>
          {usage?.last?.context_tokens != null
            ? `${tokens(usage.last.context_tokens)} / ${tokens(usage.context_window)} context`
            : `0 / ${tokens(usage?.context_window ?? 128_000)} context`}
        </span>
      </Tooltip>
      {usage?.last ? (
        <Tooltip title="Tokens used adds up every AI call of the answer: each call re-reads the instructions and the data found so far, so it is larger than the context of one call. Greetings use no AI at all.">
          <span className="ms-auto">
            Last answer {usage.last.seconds}s
            {usage.last.ai_calls != null && <> · {usage.last.ai_calls === 0 ? "no AI" : `${usage.last.ai_calls} AI call${usage.last.ai_calls === 1 ? "" : "s"}`}</>}
            {" "}· {tokens(usage.last.input_tokens + usage.last.output_tokens)} tokens used · this chat {tokens(usage.total_tokens)}
          </span>
        </Tooltip>
      ) : <span className="ms-auto">Shift+Enter for a new line</span>}
    </div>
  );
}

/** First line of a card's summary, for the pinned bar. */
const firstLine = (t: string): string => (t.split("\n").find((l) => l.trim()) ?? t).replace(/[\u2014\u2013]/g, "-");

const jumpTo = (id: number) => document.getElementById(`bmate-action-${id}`)?.scrollIntoView({ behavior: "smooth", block: "center" });

/**
 * Everything still waiting for the admin, pinned above the chat like a pinned chat message:
 * changes with Confirm / Cancel right there, and an open question with a link to it. Clicking
 * the text jumps to the full card. Hidden when nothing is waiting.
 */
/** One background task: what it is, how far it got, and why it stopped if it did. */
function TaskProgressCard({ task }: { task: BmateTask }) {
  const moving = task.status === "planned" || task.status === "running";
  const tone = task.status === "failed" ? "danger" : task.status === "waiting" ? "warning" : "primary";
  return (
    <div className={`d-flex align-items-center gap-3 rounded border border-${tone} bg-light-${tone} px-4 py-2 mb-2 fs-7`} role="status">
      {moving ? <LoadingOutlined className={`text-${tone}`} /> : <RobotOutlined className={`text-${tone}`} />}
      <div style={{ minWidth: 0 }}>
        <div className="fw-semibold text-truncate">{task.title || "Background task"}</div>
        <div className="text-muted" style={{ overflowWrap: "anywhere" }}>{progressLine(task)}</div>
      </div>
    </div>
  );
}

function PinnedBar({ actions, deciding, busy, onDecide }: {
  actions: Action[]; deciding: number | null; busy: boolean; onDecide: (a: Action, approve: boolean) => void;
}) {
  const [expanded, setExpanded] = useState(false);
  const waiting = actions.filter((a) => a.status === "pending" || a.status === "question");
  if (!waiting.length) return null;
  const shown = expanded ? waiting : waiting.slice(-1);
  return (
    <div className="border border-warning rounded bg-light-warning px-3 py-2 mb-3 flex-shrink-0" style={{ maxWidth: 1100, width: "100%", margin: "0 auto" }}>
      <div className="d-flex align-items-center gap-2 fs-8 fw-semibold text-gray-700 mb-1">
        <PushpinFilled className="text-warning" />
        {waiting.length === 1 ? "Waiting for you" : `${waiting.length} waiting for you`}
        {waiting.length > 1 && (
          <Button type="link" size="small" className="ms-auto p-0 fs-8" onClick={() => setExpanded((v) => !v)}>
            {expanded ? "Show less" : "Show all"}
          </Button>
        )}
      </div>
      <div style={{ maxHeight: expanded ? 220 : undefined, overflowY: expanded ? "auto" : undefined }}>
        {shown.map((a) => (
          <div key={a.id} className="d-flex align-items-center gap-2 py-1" style={{ minWidth: 0 }}>
            <span
              role="button"
              className="flex-grow-1 text-truncate fs-7 text-gray-900"
              style={{ cursor: "pointer", minWidth: 0 }}
              title="Show the full card"
              onClick={() => jumpTo(a.id)}
            >
              {a.status === "question" ? <QuestionCircleOutlined className="me-1 text-primary" /> : null}
              {firstLine(a.summary)}
            </span>
            {a.status === "pending" ? (
              <>
                <Button size="small" type="primary" icon={<CheckOutlined />} loading={deciding === a.id} disabled={busy} onClick={() => onDecide(a, true)}>Confirm</Button>
                <Button size="small" icon={<CloseOutlined />} disabled={deciding === a.id || busy} onClick={() => onDecide(a, false)}>Cancel</Button>
              </>
            ) : (
              <Button size="small" onClick={() => jumpTo(a.id)}>Answer</Button>
            )}
          </div>
        ))}
      </div>
    </div>
  );
}

/** This month's numbers and what is going on, above the suggested questions. */
function AccountSummary({ summary }: { summary: Summary | null }) {
  if (!summary || (!summary.stats.length && !summary.status.length)) return null;
  const color = (t?: string) => (t === "good" ? "#50cd89" : t === "bad" ? "#f1416c" : undefined);
  return (
    <div className="mb-6 mx-auto" style={{ maxWidth: 820 }}>
      <div className="d-flex flex-wrap gap-3 justify-content-center">
        {summary.stats.map((s) => (
          <div key={s.label} className="border rounded px-4 py-3 text-start" style={{ minWidth: 150 }}>
            <div className="text-muted fs-8">{s.label}</div>
            <div className="fw-bold fs-4" style={{ color: color(s.tone) }}>{s.value}</div>
            {s.note && <div className="text-muted fs-8">{s.note}</div>}
          </div>
        ))}
      </div>
      {summary.status.length > 0 && <div className="text-muted fs-7 mt-3">{summary.status.join(" · ")}</div>}
    </div>
  );
}

/** A proposed or finished change, an Excel file, or a small change that already ran. */
function ActionCard({ action: a, marketId, deciding, onDecide }: { action: Action; marketId: string | null; deciding: boolean; onDecide: (approve: boolean) => void }) {
  const auto = ranAutomatically(a);
  const isFile = a.tool === "export_report";
  return (
    <div className="d-flex mb-4">
      <div className="border border-warning rounded px-4 py-3 bg-light-warning" style={{ maxWidth: "85%", minWidth: 0, overflowWrap: "anywhere" }}>
        <div className="d-flex align-items-center gap-2 mb-2">
          <span className="fw-bold">{isFile ? "Excel file" : auto ? "Small change" : "Proposed change"}</span>
          <Tag color={STATUS_LOOK[a.status]?.color}>
            {isFile && a.status === "done" ? "Ready" : auto && a.status === "done" ? "Done automatically" : STATUS_LOOK[a.status]?.label ?? a.status}
          </Tag>
        </div>
        <RichText text={a.summary} />
        {isFile && a.status === "done" && marketId && (
          <Button className="mt-3" type="primary" icon={<DownloadOutlined />} onClick={() => void downloadExport(a, marketId)}>
            Download
          </Button>
        )}
        {auto && !isFile && (
          <div className="text-muted fs-8 mt-2">
            Small and easy to take back, so it ran without Confirm.{" "}
            {a.status !== "done"
              ? (a.result as { text?: string } | null)?.text
              : /History page/.test(String((a.result as { undo_hint?: string } | null)?.undo_hint ?? "History page"))
                ? <>Undo it on the <Link to="/history">History</Link> page.</>
                : (a.result as { undo_hint?: string } | null)?.undo_hint}
          </div>
        )}
        {a.status === "pending" ? (
          <div className="d-flex gap-2 mt-3">
            <Tooltip title="Runs this on the seller's Amazon account now.">
              <Button type="primary" icon={<CheckOutlined />} loading={deciding} onClick={() => onDecide(true)}>Confirm</Button>
            </Tooltip>
            <Button icon={<CloseOutlined />} disabled={deciding} onClick={() => onDecide(false)}>Cancel</Button>
          </div>
        ) : null}
      </div>
    </div>
  );
}

/**
 * B Mate asking which products, as a searchable list with pictures. For a new campaign it is
 * every product in the store (the manual campaign page's list); for Autopilot, the products
 * already in ads (the Autopilot page's list). The answer goes back as a chat message
 * ("All products" or "Products: <ASINs>").
 */
function ProductPickCard({ action, marketId, active, onAnswer }: { action: Action; marketId: string; active: boolean; onAnswer: (answer: string) => void }) {
  const [products, setProducts] = useState<PickerProduct[]>([]);
  const [loading, setLoading] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const answered = (action.result as { answer?: string } | null)?.answer ?? null;
  const open = action.status === "question";

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setLoading(true);
    const catalog = action.args?.source !== "advertised";
    const url = catalog
      ? `report/product-list?no_pagination=1&marketplace_id=${marketId}`
      : `rule-management/get-advertised-asins?marketplace_id=${marketId}`;
    httpClient.get<any>(url, {}, true).then((res) => {
      if (cancelled) return;
      const body = (res as any).data;
      const raw = catalog ? body?.records : body?.data;
      const rows: any[] = res.status ? (Array.isArray(raw) ? raw : raw?.data || raw?.records || []) : [];
      setProducts(catalog
        ? rows.map((r) => ({ asin: r?.asin1 ?? r?.asin, sku: r?.seller_sku ?? null, title: r?.item_name ?? null, image: r?.image_url ?? null }))
        : rows);
      setLoading(false);
    });
    return () => { cancelled = true; };
  }, [open, marketId, action.args?.source]);

  return (
    <div className="d-flex mb-4">
      <div className="border border-primary rounded px-4 py-3 bg-light-primary" style={{ width: 640, maxWidth: "85%", minWidth: 0, overflowWrap: "anywhere" }}>
        <div className="fw-bold fs-6 mb-3"><QuestionCircleOutlined className="me-2 text-primary" />{action.summary.replace(/[\u2014\u2013]/g, "-")}</div>
        {open ? (
          <>
            <ProductMultiSelect
              products={products}
              value={picked}
              onChange={setPicked}
              loading={loading}
              size="middle"
              emptyText="No product found. Type or paste an ASIN to add it."
            />
            <div className="d-flex gap-2 mt-3">
              <Button type="primary" disabled={!active || !picked.length} onClick={() => onAnswer(`Products: ${picked.join(", ")}`)}>
                Use {picked.length || ""} product{picked.length === 1 ? "" : "s"}
              </Button>
              <Button disabled={!active} onClick={() => onAnswer("All products")}>All products</Button>
            </div>
            <div className="text-muted fs-8 mt-2">Or type your own answer below.</div>
          </>
        ) : (
          <div className="fs-7">
            <Tag color={action.status === "cancelled" ? "default" : "green"} bordered={false} className="m-0">{action.status === "cancelled" ? "Cancelled" : "Answered"}</Tag>
            {answered && <span className="ms-2">{answered}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * A question B Mate is asking, as clickable options (like Claude Code's questions). Clicking
 * an option sends it as the admin's answer; they can also type their own answer in the box
 * below. When more than one may be picked, options are tick boxes and a Send button.
 */
function QuestionCard({ action, active, onAnswer }: { action: Action; active: boolean; onAnswer: (answer: string) => void }) {
  const options = action.args?.options ?? [];
  const multi = action.args?.multi_select === true;
  const [picked, setPicked] = useState<string[]>([]);
  const answered = (action.result as { answer?: string } | null)?.answer ?? null;

  return (
    <div className="d-flex mb-4">
      <div className="border border-primary rounded px-4 py-3 bg-light-primary" style={{ maxWidth: "85%", minWidth: 0, overflowWrap: "anywhere" }}>
        <div className="fw-bold fs-6 mb-3"><QuestionCircleOutlined className="me-2 text-primary" />{action.summary.replace(/[—–]/g, "-")}</div>
        {action.status === "question" ? (
          <>
            <div className="d-flex flex-column gap-2">
              {options.map((o, i) => multi ? (
                <Checkbox
                  key={o.label}
                  disabled={!active}
                  checked={picked.includes(o.label)}
                  onChange={(e) => setPicked((p) => (e.target.checked ? [...p, o.label] : p.filter((x) => x !== o.label)))}
                >
                  <span className="fw-semibold">{o.label}</span>
                  {o.description && <span className="text-muted fs-7"> - {o.description}</span>}
                </Checkbox>
              ) : (
                <Button
                  key={o.label}
                  disabled={!active}
                  onClick={() => onAnswer(o.label)}
                  className="text-start h-auto py-2"
                  style={{ whiteSpace: "normal" }}
                >
                  <span className="text-muted me-2">{i + 1}.</span>
                  <span className="fw-semibold">{o.label}</span>
                  {o.description && <div className="text-muted fs-7 ms-5">{o.description}</div>}
                </Button>
              ))}
            </div>
            {multi && (
              <Button type="primary" className="mt-3" disabled={!active || !picked.length} onClick={() => onAnswer(picked.join(", "))}>
                Send
              </Button>
            )}
            <div className="text-muted fs-8 mt-2">Or type your own answer below.</div>
          </>
        ) : (
          <div className="fs-7">
            <Tag color="green" bordered={false} className="m-0">Answered</Tag>
            {answered && <span className="ms-2">{answered}</span>}
          </div>
        )}
      </div>
    </div>
  );
}
