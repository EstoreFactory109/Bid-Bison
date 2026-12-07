import dayjs from "dayjs";
import { formatLastActive } from "./activity-format";

/** "Active now" (green) / "5m ago" / "Never". `lastActiveAt` in Unix seconds. */
const LastActiveBadge = ({ lastActiveAt, isActiveNow, now }: { lastActiveAt: number | null | undefined; isActiveNow: boolean; now?: number }) => {
  if (isActiveNow) {
    return (
      <span className="badge badge-light-success fw-bold d-inline-flex align-items-center gap-1 text-nowrap">
        <span className="rounded-circle" style={{ width: 7, height: 7, background: "#17c653" }} />
        Active now
      </span>
    );
  }
  const ago = formatLastActive(lastActiveAt, now);
  if (!ago) return <span className="text-muted fs-7 text-nowrap">Never</span>;
  return (
    <span className="text-gray-700 fs-7 text-nowrap" title={dayjs.unix(Number(lastActiveAt)).format("MMM D, YYYY h:mm A")}>
      {ago}
    </span>
  );
};

export default LastActiveBadge;
