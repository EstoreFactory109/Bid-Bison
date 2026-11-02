import { Tooltip } from "antd";
import dayjs from "dayjs";

/**
 * "New" next to a product launched in the last 30 days (backend utils/product-launch.util.ts:
 * `is_new` and `launched_at` on product rows).
 */
export function launchTooltip(launchedAt: string | null | undefined): string {
  return launchedAt ? `Launched ${dayjs(launchedAt).format("MMM D, YYYY")}` : "Launched in the last 30 days";
}

export default function NewBadge({ isNew, launchedAt }: { isNew?: boolean | null; launchedAt?: string | null }) {
  if (!isNew) return null;
  return (
    <Tooltip title={launchTooltip(launchedAt)}>
      <span className="badge badge-light-primary fs-8 fw-bold ms-2 align-middle">New</span>
    </Tooltip>
  );
}
