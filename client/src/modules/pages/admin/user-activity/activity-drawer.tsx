import { useCallback, useMemo, useState } from "react";
import { Drawer, Segmented, Spin } from "antd";
import dayjs from "dayjs";
import { MakeApiCall } from "../../../../apis/make-api-call";
import LastActiveBadge from "./last-active-badge";
import { useNow, usePolling } from "./use-polling";
import {
  actorLabel, formatDuration, formatPageTime, isStaffActor, type ActorKind,
} from "./activity-format";

/**
 * One customer's activity: status, time spent, and every sitting with the pages opened in it
 * and the time on each. Used by the User Activity page and by Manage Users -> View activity.
 * Refreshes every 30 s while open.
 */

interface Sitting {
  activity_id: string;
  actor: { kind: ActorKind; name: string | null };
  started_at: number;
  ended_at: number;
  seconds: number;
  pages: Array<{ label: string; path: string; started_at: number; seconds: number }>;
}

interface Timeline {
  user: { user_id: number; name: string | null; email: string | null; last_active_at: number | null };
  is_active_now: boolean;
  days: number;
  totals: { last_24h_seconds: number; last_7d_seconds: number };
  sittings: Sitting[];
}

const DAY_OPTIONS = [7, 30, 90];
const REFRESH_MS = 30_000;

const dayHeading = (sec: number): string => {
  const d = dayjs.unix(sec);
  if (d.isSame(dayjs(), "day")) return "Today";
  if (d.isSame(dayjs().subtract(1, "day"), "day")) return "Yesterday";
  return d.format("ddd, D MMM");
};
const clock = (sec: number) => dayjs.unix(sec).format("h:mm A");

const Stat = ({ label, value }: { label: string; value: string }) => (
  <div className="border rounded px-4 py-3 flex-grow-1">
    <div className="text-muted fs-8 text-uppercase fw-semibold">{label}</div>
    <div className="fs-4 fw-bold mt-1">{value}</div>
  </div>
);

const SittingCard = ({ sitting }: { sitting: Sitting }) => {
  const staff = isStaffActor(sitting.actor.kind);
  const who = actorLabel(sitting.actor);
  return (
    <div
      className="rounded px-4 py-3 mb-3"
      style={{ border: `1px ${staff ? "dashed" : "solid"} var(--color-border, #e4e6ef)`, opacity: staff ? 0.85 : 1 }}
    >
      <div className="d-flex align-items-center flex-wrap gap-2 fs-7">
        <span className="fw-bold">{clock(sitting.started_at)} - {clock(sitting.ended_at)}</span>
        <span className="text-muted">· {formatPageTime(sitting.seconds)}</span>
        {who && <span className="badge badge-light-warning ms-auto">{who}</span>}
      </div>
      <ol className="list-unstyled mt-3 mb-0">
        {sitting.pages.map((p, i) => (
          <li key={`${p.started_at}-${i}`} className="d-flex align-items-center gap-2 fs-7 py-1">
            <span
              className="rounded-circle flex-shrink-0"
              style={{ width: 6, height: 6, background: staff ? "#a1a5b7" : "var(--bs-primary, #3e97ff)" }}
            />
            <span className={`text-truncate ${staff ? "text-muted" : ""}`} title={p.path}>{p.label}</span>
            <span className="ms-auto text-muted flex-shrink-0">{clock(p.started_at)} · {formatPageTime(p.seconds)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
};

const ActivityDrawer = ({ userId, title, onClose }: { userId: number | null; title?: string | null; onClose: () => void }) => {
  const [days, setDays] = useState(7);
  const [data, setData] = useState<Timeline | null>(null);
  const [error, setError] = useState("");
  const now = useNow();

  const load = useCallback(async () => {
    if (!userId) return;
    const res = await MakeApiCall(`admin/user-activity/users/${userId}?days=${days}`, "get", null, true);
    if (res?.status) {
      setData(((res.data as any)?.data ?? null) as Timeline | null);
      setError("");
    } else {
      setError(res?.message || "Could not load this activity");
    }
  }, [userId, days]);

  usePolling(load, REFRESH_MS, Boolean(userId));

  const byDay = useMemo(() => {
    const groups: Array<{ heading: string; sittings: Sitting[] }> = [];
    for (const s of data?.sittings ?? []) {
      const heading = dayHeading(s.started_at);
      const last = groups[groups.length - 1];
      if (last?.heading === heading) last.sittings.push(s);
      else groups.push({ heading, sittings: [s] });
    }
    return groups;
  }, [data]);

  const close = () => { setData(null); setError(""); setDays(7); onClose(); };
  const current = data?.sittings.find((s) => !isStaffActor(s.actor.kind))?.pages.slice(-1)[0];

  return (
    <Drawer
      open={Boolean(userId)}
      onClose={close}
      width={520}
      destroyOnClose
      title={
        <div>
          <div className="text-muted fs-8 text-uppercase">Activity</div>
          <div className="fs-5 fw-bold text-truncate">{data?.user.name || title || "..."}</div>
          {data?.user.email && <div className="text-muted fs-7 fw-normal">{data.user.email}</div>}
          {data && (
            <div className="d-flex align-items-center gap-2 mt-2 fs-7 fw-normal">
              <LastActiveBadge lastActiveAt={data.user.last_active_at} isActiveNow={data.is_active_now} now={now} />
              {data.is_active_now && current && <span className="text-muted">on <span className="text-gray-800">{current.label}</span></span>}
              {!data.is_active_now && data.user.last_active_at && <span className="text-muted">last active</span>}
            </div>
          )}
        </div>
      }
    >
      {error && <div className="alert alert-danger py-3">{error}</div>}
      {!data && !error && (
        <div className="d-flex justify-content-center py-10"><Spin /></div>
      )}
      {data && (
        <>
          <div className="d-flex gap-3">
            <Stat label="Last 24 hours" value={formatDuration(data.totals.last_24h_seconds)} />
            <Stat label="Last 7 days" value={formatDuration(data.totals.last_7d_seconds)} />
          </div>

          <div className="d-flex align-items-center justify-content-between mt-6 mb-3">
            <span className="fw-bold fs-6">Pages viewed</span>
            <Segmented
              size="small"
              value={days}
              options={DAY_OPTIONS.map((d) => ({ value: d, label: `${d} days` }))}
              onChange={(v) => { setDays(Number(v)); setData(null); }}
            />
          </div>

          {byDay.length === 0 ? (
            <div className="text-center text-muted border border-dashed rounded py-10">
              No pages viewed in the last {days} days.
            </div>
          ) : (
            byDay.map((g) => (
              <section key={g.heading} className="mb-4">
                <div className="text-muted fs-8 fw-bold text-uppercase mb-2">{g.heading}</div>
                {g.sittings.map((s) => <SittingCard key={`${s.activity_id}-${s.actor.kind}`} sitting={s} />)}
              </section>
            ))
          )}
          <p className="text-muted fs-8 mt-6 mb-0">
            Time counts only while the page is open and the person is using it. Visits by Bid Bison staff or
            an agency are shown dashed and never count as the customer being active. History is kept for 90 days.
          </p>
        </>
      )}
    </Drawer>
  );
};

export default ActivityDrawer;
