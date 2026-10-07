import { Button, Empty, Popconfirm, Table, Tabs, Tag, Tooltip } from "antd";
import { useNavigate } from "react-router-dom";
import dayjs from "dayjs";
import { SHOW_DAYPARTING } from "./flags";

/**
 * What Autopilot proposed, split the same four ways the History below it is.
 *
 * One plan is produced per week and it covers more than one feature at once — it assigns a
 * bid strategy to every campaign AND sets the harvesting thresholds — so a single table of
 * plans could only ever show the first of those. A seller looking at the keyword side had no
 * way to see what the planner had decided for it.
 *
 * The tabs mirror History deliberately, in the same order. Those are the four things this
 * product automates, and a seller who learns the split in one place should not have to learn
 * a different one a card away.
 *
 * TWO OF THEM ARE HONESTLY EMPTY. Stock rules are a threshold the seller sets once, not
 * something re-planned weekly, and day-parting schedule generation is not built yet. Both
 * say so in their own words rather than showing an empty table, which would read as "the
 * planner ran and decided nothing" — the one reading that is actually false.
 */

const STATUS_TAG: Record<string, { color: string; label: string }> = {
  pending:    { color: "default",    label: "Nothing to do" },
  staged:     { color: "processing", label: "Awaiting your approval" },
  applied:    { color: "success",    label: "Applied" },
  discarded:  { color: "default",    label: "Discarded" },
  failed:     { color: "error",      label: "Stopped" },
  superseded: { color: "default",    label: "Replaced" },
};

/**
 * Day, month, year — never the browser's locale default.
 *
 * `toLocaleString` gives 10/07/2026, which is the tenth of July to half the world and the
 * seventh of October to the other half. A spelled month cannot be read two ways, and these
 * dates sit beside bid changes someone may be about to undo.
 */
const when = (v: number | null) => (v ? dayjs(v * 1000).format("DD MMM YYYY, HH:mm") : "-");

/**
 * Why this plan exists, in words.
 *
 * More than one plan can land on the same day — the weekly one, then another because the
 * seller pressed Plan now, or because they switched Autopilot on. Without this, two rows an
 * hour apart look like the planner ran twice by accident, and the seller has no way to tell
 * which of them was their own doing.
 */
const TRIGGER_LABEL: Record<string, string> = {
  weekly: "Weekly plan",
  manual: "You pressed Plan now",
  first:  "First plan for this account",
};

/** Timestamp with the reason underneath, so same-day rows explain themselves. */
const WhenCell = (v: number | null, row: any) => (
  <div>
    <div>{when(v)}</div>
    <div className="text-muted fs-8">{TRIGGER_LABEL[row?.trigger] ?? row?.trigger ?? ""}</div>
  </div>
);

const StatusCell = ({ v }: { v: string }) => {
  const t = STATUS_TAG[v] ?? { color: "default", label: v };
  return <Tag color={t.color}>{t.label}</Tag>;
};

const PlannerCell = ({ v }: { v: string }) =>
  v === "ai" ? (
    <Tag color="purple">AI</Tag>
  ) : (
    // Worth surfacing rather than hiding: a run of these means the AI provider is failing
    // and the account is being managed by thresholds alone.
    <Tooltip title="Generated from thresholds because the AI planner was unavailable.">
      <Tag>Rule-based</Tag>
    </Tooltip>
  );

/** A tab with nothing to plan — said in words, not as an empty table. */
const NothingPlanned = ({
  title, body, action,
}: {
  title: string;
  body: string;
  action?: { label: string; onClick: () => void };
}) => (
  <div className="text-center py-10">
    <div className="fw-bold fs-5 mb-2">{title}</div>
    <div className="text-muted fs-7 mx-auto mb-5" style={{ maxWidth: 520 }}>{body}</div>
    {action && <Button onClick={action.onClick}>{action.label}</Button>}
  </div>
);

const PlanTabs = ({
  feature,
  onFeatureChange,
  plans,
  loading,
  canPlan,
  generating,
  onGenerate,
  onReview,
  onApply,
  applyingId,
  onAddStock,
}: {
  /** Controlled by the page, so a card above can open its own feature's plans. */
  feature: string;
  onFeatureChange: (f: string) => void;
  plans: any[];
  loading: boolean;
  canPlan: boolean;
  generating: boolean;
  onGenerate: () => void;
  onReview: (id: number) => void;
  onApply: (id: number) => void;
  applyingId: number | null;
  onAddStock: () => void;
}) => {
  const navigate = useNavigate();

  const staged = plans.filter((p) => p?.status === "staged");

  /** Review / Apply, shared by both real tabs so a plan can be acted on from either. */
  const actionCell = (_: unknown, row: any) => {
    if (row.status === "staged") {
      return (
        <div className="d-flex align-items-center gap-2">
          <Button size="small" onClick={() => onReview(row.id)}>Review</Button>
          <Popconfirm
            title="Apply this plan?"
            description="The strategies in it start managing bids on your campaigns."
            okText="Apply"
            onConfirm={() => onApply(row.id)}
          >
            <Button size="small" type="primary" loading={applyingId === row.id}>Apply</Button>
          </Popconfirm>
        </div>
      );
    }
    if (row.status === "applied") return <Button size="small" onClick={() => onReview(row.id)}>View</Button>;
    return null;
  };

  const bidColumns = [
    { title: "When", dataIndex: "created_at", width: 190, render: WhenCell },
    { title: "Status", dataIndex: "status", width: 180, render: (v: string) => <StatusCell v={v} /> },
    {
      title: "Campaigns",
      dataIndex: "assignment_count",
      width: 120,
      // null is NOT zero. A plan that failed before it validated has no assignments
      // RECORDED, which is a different thing from having looked and found none.
      render: (v: number | null) =>
        v == null ? <span className="text-muted">—</span> : <span className="fw-semibold">{v}</span>,
    },
    { title: "Planner", dataIndex: "source", width: 120, render: (v: string) => <PlannerCell v={v} /> },
    {
      title: "What it did",
      dataIndex: "summary",
      // Capped and clamped to two lines, with the whole thing on hover. A model's summary
      // runs to a paragraph when it feels like it, and one chatty plan was stretching every
      // other row in the table to match it.
      width: 320,
      render: (v: string | null, row: any) => {
        const text = row.error || v || null;
        if (!text) {
          const rejections = (() => {
            try { return JSON.parse(row?.rejections ?? "[]"); } catch { return []; }
          })();
          return (
            <span className="text-muted fs-8">
              {rejections.length ? `${rejections.length} item(s) filtered out` : "-"}
            </span>
          );
        }
        return (
          <Tooltip title={text}>
            <span
              className={`fs-8 ${row.error ? "text-muted" : ""}`}
              style={{
                display: "-webkit-box",
                WebkitLineClamp: 2,
                WebkitBoxOrient: "vertical",
                overflow: "hidden",
              }}
            >
              {text}
            </span>
          </Tooltip>
        );
      },
    },
    { title: "Action", width: 190, render: actionCell },
  ];

  const harvestColumns = [
    { title: "When", dataIndex: "created_at", width: 190, render: WhenCell },
    { title: "Status", dataIndex: "status", width: 180, render: (v: string) => <StatusCell v={v} /> },
    {
      title: "Promoting",
      width: 240,
      render: (_: unknown, row: any) => {
        if (row.harvest_enabled == null) return <span className="text-muted">—</span>;
        if (!row.harvest_enabled) return <Tag>Off in this plan</Tag>;
        return (
          <span className="fs-8">
            after <strong>{row.harvest_min_clicks}</strong> clicks, ACoS under{" "}
            <strong>{row.harvest_acos_multiple}×</strong> target
          </span>
        );
      },
    },
    {
      title: "Negating",
      width: 240,
      render: (_: unknown, row: any) => {
        if (row.negation_enabled == null) return <span className="text-muted">—</span>;
        if (!row.negation_enabled) return <Tag>Off in this plan</Tag>;
        return (
          <span className="fs-8">
            after <strong>{row.negation_min_clicks}</strong> clicks with no sale,{" "}
            {String(row.negation_match_type ?? "").replace("NEGATIVE_", "").toLowerCase()}
          </span>
        );
      },
    },
    {
      title: "Campaigns",
      dataIndex: "harvest_campaigns",
      width: 110,
      render: (v: number | null) => (v == null ? <span className="text-muted">—</span> : v),
    },
    { title: "Action", width: 190, render: actionCell },
  ];

  const table = (columns: any[]) => (
    <Table
      rowKey="id"
      size="small"
      loading={loading}
      dataSource={plans}
      columns={columns}
      pagination={false}
      // Scrolled rather than left to run on. An account planning weekly has fifty rows
      // within a year, and this is one tab of one card, not the page.
      scroll={{ x: "max-content", y: 360 }}
      locale={{
        emptyText: (
          <Empty
            image={Empty.PRESENTED_IMAGE_SIMPLE}
            description="No plans yet. Set your targets and switch Autopilot on, and the first plan arrives within a day."
          />
        ),
      }}
    />
  );

  return (
    <div>
      <div className="d-flex align-items-baseline justify-content-between gap-4 flex-wrap mb-4">
        {/* The replacement rule is stated here because it is what makes two plans on the
            same day legible: only the newest unapplied one can still be acted on. Without
            it, a "Replaced" tag on a plan from an hour ago looks like a fault. */}
        <div className="text-muted fs-8">
          What Autopilot proposed, and what happened to it. Only one plan can be waiting at a
          time — a newer one <strong>replaces</strong> any you have not applied, so review it
          before then. Plans you already applied are kept as they are.
        </div>
        {canPlan && (
          <Button size="small" loading={generating} onClick={onGenerate}>Plan now</Button>
        )}
      </div>

      {/* Above the tabs, not inside one. A plan covers every feature at once, so a seller
          sitting on the Harvesting tab must not be the one person who never sees that
          something is waiting for them. */}
      {staged.length > 0 && (
        <div className="alert alert-primary d-flex align-items-center justify-content-between gap-4 flex-wrap py-4 px-4 mb-5">
          <div style={{ minWidth: 0 }}>
            <div className="fw-bold">
              {staged.length === 1
                ? "A plan is waiting for your approval"
                : `${staged.length} plans are waiting for your approval`}
            </div>
            <div className="fs-8 mt-1">Nothing changes on your campaigns until you apply it.</div>
          </div>
          <div className="d-flex align-items-center gap-2 flex-shrink-0">
            <Button onClick={() => onReview(staged[0].id)}>Review</Button>
            <Popconfirm
              title="Apply this plan?"
              description="The strategies in it start managing bids on your campaigns."
              okText="Apply"
              onConfirm={() => onApply(staged[0].id)}
            >
              <Button type="primary" loading={applyingId === staged[0].id}>Apply</Button>
            </Popconfirm>
          </div>
        </div>
      )}

      <Tabs
        activeKey={feature}
        onChange={onFeatureChange}
        items={[
          { key: "bid", label: "Bid strategies", children: table(bidColumns) },
          // Hidden until Autopilot can actually plan a schedule — see lib/flags.ts.
          ...(SHOW_DAYPARTING ? [{
            key: "dayparting",
            label: "Day parting",
            children: (
              <NothingPlanned
                title="Autopilot does not plan day parting yet"
                body="Raising and lowering bids by time of day needs several weeks of hourly data before a schedule can be worked out from it. We are collecting that now. Until then, you can set a schedule yourself."
                action={{ label: "Set a schedule", onClick: () => navigate("/automation/day-parting") }}
              />
            ),
          }] : []),
          { key: "harvesting", label: "Keyword harvesting", children: table(harvestColumns) },
          {
            key: "stock",
            label: "Stock rules",
            children: (
              <NothingPlanned
                title="Stock rules are not re-planned each week"
                body="A stock rule is one threshold — pause ads below this many days of cover, bring them back above that. It does not change with performance, so there is nothing for the planner to decide. Set it once and it runs."
                action={{ label: "Set up a stock rule", onClick: onAddStock }}
              />
            ),
          },
        ]}
      />
    </div>
  );
};

export default PlanTabs;
