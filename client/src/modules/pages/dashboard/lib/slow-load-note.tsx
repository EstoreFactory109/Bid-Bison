import { useEffect, useState } from "react";

/**
 * "Loading your data" line for a Dashboard that is still waiting on its panels. Shown only after
 * `afterSeconds`, so a normal load never flashes it, and says how many of the panels are in, so a
 * large account (Master Tops took about a minute) does not look broken.
 */
export default function SlowLoadNote({
  panels,
  afterSeconds = 4,
}: {
  /** One entry per Dashboard panel: true while it is still loading. */
  panels: boolean[];
  afterSeconds?: number;
}) {
  const waiting = panels.filter(Boolean).length;
  const [seconds, setSeconds] = useState(0);

  useEffect(() => {
    if (waiting === 0) {
      setSeconds(0);
      return undefined;
    }
    const timer = window.setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => window.clearInterval(timer);
  }, [waiting === 0]);

  if (waiting === 0 || seconds < afterSeconds) return null;
  const done = panels.length - waiting;
  return (
    <div
      className="d-flex align-items-center gap-3 mb-4 px-4 py-3 rounded"
      style={{ background: "var(--color-surface)", border: "1px dashed var(--color-border)" }}
      role="status"
    >
      <span className="spinner-border spinner-border-sm" aria-hidden="true" />
      <span>
        Loading your data ({done} of {panels.length} sections ready, {seconds}s). Large accounts can take up to a minute;
        each section appears as soon as it is ready.
      </span>
    </div>
  );
}
