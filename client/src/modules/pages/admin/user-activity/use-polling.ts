import { useEffect, useState } from "react";

/** Re-render every `ms` so "12s ago" keeps counting between refreshes. */
export const useNow = (ms = 10_000): number => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
};

/** Runs `fn` now and every `ms` while the browser tab is visible. */
export const usePolling = (fn: () => void, ms: number, enabled = true): void => {
  useEffect(() => {
    if (!enabled) return undefined;
    fn();
    const id = setInterval(() => {
      if (document.visibilityState === "visible") fn();
    }, ms);
    return () => clearInterval(id);
  }, [fn, ms, enabled]);
};
