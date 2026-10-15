import { Button, Empty, Input, Select, Spin, Tag, Tooltip } from "antd";
import { CheckOutlined, CloseOutlined, PlusOutlined, RobotOutlined, SendOutlined, UserOutlined } from "@ant-design/icons";
import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { httpClient } from "../../../../core/api/httpClient";
import { DisplayNotification } from "../../../../config";

/**
 * B Mate — the admin-only AI assistant for one seller account.
 *
 * Pick a seller and marketplace, then ask in plain words: "How are sales this month?",
 * "Which keywords waste money?", "Raise bids on my best keywords", "Build a campaign for
 * these products". B Mate looks things up in the account and asks follow-up questions
 * before proposing anything.
 *
 * Nothing changes on Amazon from the chat itself. Every change B Mate proposes appears as
 * a card with Confirm / Cancel, and only Confirm runs it.
 */

interface Account { user_id: number; name: string | null; seller_name: string | null; email: string | null }
interface Market { marketplace_id: string; name: string | null; currency: string }
interface Msg { id: number; role: "user" | "assistant"; content: string; created_at: number }
interface Action { id: number; tool: string; summary: string; status: string; result: unknown; created_at: number }
interface Conv { id: number; title: string | null; marketplace_id: string; updated_at: number }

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
  cancelled: { color: "default", label: "Cancelled" },
};

const accountLabel = (a: Account): string =>
  `${a.seller_name || a.name || "Account"}${a.email ? ` (${a.email})` : ""} #${a.user_id}`;

/** Plain text with **bold**, bullet lines kept, and table-like lines in a fixed-width font. */
function RichText({ text }: { text: string }) {
  const lines = text.replace(/[—–]/g, "-").split("\n");
  const bold = (s: string): ReactNode[] =>
    s.split(/(\*\*[^*]+\*\*)/g).map((part, i) =>
      part.startsWith("**") && part.endsWith("**") ? <b key={i}>{part.slice(2, -2)}</b> : <Fragment key={i}>{part}</Fragment>);
  return (
    <div>
      {lines.map((l, i) => {
        const table = l.trim().startsWith("|");
        if (/^\s*\|?\s*-{3,}/.test(l) && table) return null;
        return (
          <div key={i} style={table ? { fontFamily: "monospace", fontSize: 12, whiteSpace: "pre" } : { whiteSpace: "pre-wrap", minHeight: l.trim() ? undefined : 8 }}>
            {bold(l.replace(/^#{1,4}\s*/, ""))}
          </div>
        );
      })}
    </div>
  );
}

export default function BMate() {
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [account, setAccount] = useState<Account | null>(null);
  const [markets, setMarkets] = useState<Market[]>([]);
  const [marketId, setMarketId] = useState<string | null>(null);
  const [convs, setConvs] = useState<Conv[]>([]);
  const [convId, setConvId] = useState<number | null>(null);
  const [messages, setMessages] = useState<Msg[]>([]);
  const [actions, setActions] = useState<Action[]>([]);
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [deciding, setDeciding] = useState<number | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const searchAccounts = async (q: string) => {
    const res = await httpClient.get<any>("admin/bmate/accounts", { q }, true);
    if (res.status) setAccounts((res.data as any)?.data ?? []);
  };
  useEffect(() => { void searchAccounts(""); }, []);

  const loadConversations = async (userId: number) => {
    const res = await httpClient.get<any>("admin/bmate/conversations", { user_id: userId }, true);
    setConvs(res.status ? ((res.data as any)?.data ?? []) : []);
  };

  const pickAccount = async (userId: number) => {
    const a = accounts.find((x) => x.user_id === userId) ?? null;
    setAccount(a);
    setConvId(null); setMessages([]); setActions([]); setMarkets([]); setMarketId(null);
    const res = await httpClient.get<any>(`admin/bmate/accounts/${userId}/marketplaces`, {}, true);
    const list: Market[] = res.status ? ((res.data as any)?.data ?? []) : [];
    setMarkets(list);
    setMarketId(list[0]?.marketplace_id ?? null);
    if (!res.status) DisplayNotification("error", "B Mate", (res as any)?.message || "Could not load this account.");
    void loadConversations(userId);
  };

  const applyConversation = (data: any) => {
    setConvId(Number(data?.conversation?.id) || null);
    setMessages(data?.messages ?? []);
    setActions(data?.actions ?? []);
  };

  const openConversation = async (id: number) => {
    const res = await httpClient.get<any>(`admin/bmate/conversations/${id}`, {}, true);
    if (res.status) {
      const data = (res.data as any)?.data;
      applyConversation(data);
      if (data?.conversation?.marketplace_id) setMarketId(String(data.conversation.marketplace_id));
    }
  };

  const send = async (message?: string) => {
    const m = (message ?? text).trim();
    if (!m || !account || !marketId || sending) return;
    setSending(true);
    setText("");
    // Shown straight away; replaced by the stored conversation when the answer arrives.
    setMessages((prev) => [...prev, { id: -Date.now(), role: "user", content: m, created_at: Math.floor(Date.now() / 1000) }]);
    const res = await httpClient.post<any>("admin/bmate/chat", {
      conversation_id: convId, user_id: account.user_id, marketplace_id: marketId, message: m,
    }, true);
    setSending(false);
    if (res.status) {
      applyConversation((res.data as any)?.data);
      void loadConversations(account.user_id);
    } else {
      DisplayNotification("error", "B Mate", (res as any)?.message || "Something went wrong.");
    }
  };

  const decide = async (a: Action, approve: boolean) => {
    setDeciding(a.id);
    const res = await httpClient.post<any>(`admin/bmate/actions/${a.id}/${approve ? "confirm" : "cancel"}`, {}, true);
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

  return (
    <div className="container-fluid">
      <div className="row g-5">
        <div className="col-xl-3">
          <div className="card h-100">
            <div className="card-header border-0 pt-5">
              <h3 className="card-title fw-bold"><RobotOutlined className="me-2 text-primary" />B Mate</h3>
            </div>
            <div className="card-body pt-2">
              <div className="text-muted fs-7 mb-3">An AI helper for one seller account. It reads the account and proposes changes; you confirm every change.</div>
              <div className="fw-semibold mb-1">Seller account</div>
              <Select
                showSearch
                filterOption={false}
                onSearch={(q) => void searchAccounts(q)}
                placeholder="Search by name, email or id"
                style={{ width: "100%" }}
                value={account?.user_id}
                onChange={(v) => void pickAccount(Number(v))}
                options={accounts.map((a) => ({ value: a.user_id, label: accountLabel(a) }))}
              />
              {account && (
                <>
                  <div className="fw-semibold mt-4 mb-1">Marketplace</div>
                  <Select
                    style={{ width: "100%" }}
                    value={marketId ?? undefined}
                    onChange={(v) => { setMarketId(v); setConvId(null); setMessages([]); setActions([]); }}
                    options={markets.map((m) => ({ value: m.marketplace_id, label: `${m.name ?? m.marketplace_id} (${m.currency})` }))}
                    notFoundContent="No connected marketplace"
                  />
                  <Button className="w-100 mt-4" icon={<PlusOutlined />} onClick={() => { setConvId(null); setMessages([]); setActions([]); }}>
                    New chat
                  </Button>
                  <div className="fw-semibold mt-5 mb-2">Earlier chats</div>
                  {convs.length ? convs.map((c) => (
                    <div
                      key={c.id}
                      role="button"
                      onClick={() => void openConversation(c.id)}
                      className={`rounded px-3 py-2 mb-1 fs-7 ${c.id === convId ? "bg-light-primary text-primary" : "bg-hover-light"}`}
                      style={{ cursor: "pointer" }}
                    >
                      <div className="text-truncate">{c.title || "Chat"}</div>
                      <div className="text-muted fs-8">{new Date(c.updated_at * 1000).toLocaleString()}</div>
                    </div>
                  )) : <div className="text-muted fs-8">None yet.</div>}
                </>
              )}
            </div>
          </div>
        </div>

        <div className="col-xl-9">
          <div className="card" style={{ height: "calc(100vh - 170px)", minHeight: 520 }}>
            <div className="card-header border-0 pt-5 d-flex align-items-center">
              <h3 className="card-title fw-bold fs-5 m-0">
                {account ? <>Talking about <span className="text-primary ms-1">{account.seller_name || account.name}</span>{market ? ` · ${market.name}` : ""}</> : "Pick a seller account to start"}
              </h3>
            </div>
            <div className="card-body d-flex flex-column" style={{ minHeight: 0 }}>
              <div className="flex-grow-1 overflow-auto pe-2" style={{ minHeight: 0 }}>
                {!account || !marketId ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="Choose a seller account and marketplace on the left." />
                ) : !timeline.length && !sending ? (
                  <div className="text-center py-10">
                    <RobotOutlined className="text-primary" style={{ fontSize: 40 }} />
                    <div className="fs-4 fw-bold mt-3">Hi, I am B Mate.</div>
                    <div className="text-muted mb-5">Ask me anything about this account, or tell me what to change.</div>
                    <div className="d-flex flex-wrap gap-2 justify-content-center">
                      {SUGGESTIONS.map((s) => <Button key={s} onClick={() => void send(s)}>{s}</Button>)}
                    </div>
                  </div>
                ) : (
                  timeline.map((t) => t.node === "msg" ? (
                    <div key={t.key} className={`d-flex mb-4 ${t.msg!.role === "user" ? "justify-content-end" : ""}`}>
                      <div
                        className={`rounded px-4 py-3 fs-6 ${t.msg!.role === "user" ? "bg-primary text-white" : "bg-light text-gray-900"}`}
                        style={{ maxWidth: "85%" }}
                      >
                        <div className={`fs-8 mb-1 ${t.msg!.role === "user" ? "text-white opacity-75" : "text-muted"}`}>
                          {t.msg!.role === "user" ? <><UserOutlined /> You</> : <><RobotOutlined /> B Mate</>}
                        </div>
                        <RichText text={t.msg!.content} />
                      </div>
                    </div>
                  ) : (
                    <div key={t.key} className="d-flex mb-4">
                      <div className="border border-warning rounded px-4 py-3 bg-light-warning" style={{ maxWidth: "85%" }}>
                        <div className="d-flex align-items-center gap-2 mb-2">
                          <span className="fw-bold">Proposed change</span>
                          <Tag color={STATUS_LOOK[t.action!.status]?.color}>{STATUS_LOOK[t.action!.status]?.label ?? t.action!.status}</Tag>
                        </div>
                        <RichText text={t.action!.summary} />
                        {t.action!.status === "pending" ? (
                          <div className="d-flex gap-2 mt-3">
                            <Tooltip title="Runs this on the seller's Amazon account now.">
                              <Button type="primary" icon={<CheckOutlined />} loading={deciding === t.action!.id} onClick={() => void decide(t.action!, true)}>
                                Confirm
                              </Button>
                            </Tooltip>
                            <Button icon={<CloseOutlined />} disabled={deciding === t.action!.id} onClick={() => void decide(t.action!, false)}>Cancel</Button>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))
                )}
                {sending && (
                  <div className="d-flex align-items-center gap-2 text-muted mb-4"><Spin size="small" /> B Mate is looking at the account...</div>
                )}
                <div ref={bottom} />
              </div>

              <div className="d-flex gap-2 mt-3">
                <Input.TextArea
                  autoSize={{ minRows: 1, maxRows: 5 }}
                  placeholder={account ? "Ask about this account or say what to change. Enter to send, Shift+Enter for a new line." : "Pick a seller account first"}
                  disabled={!account || !marketId}
                  value={text}
                  onChange={(e) => setText(e.target.value)}
                  onPressEnter={(e) => { if (!e.shiftKey) { e.preventDefault(); void send(); } }}
                />
                <Button type="primary" size="large" icon={<SendOutlined />} loading={sending} disabled={!account || !marketId || !text.trim()} onClick={() => void send()}>
                  Send
                </Button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
