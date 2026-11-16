import { useEffect, useRef } from "react";
import { useAttributionWindow } from "../attribution/attributionWindow";

/**
 * Runs `refetch` when the attribution window changes (AttributionToggle), never on mount:
 * the page's own first load already used the current window. The request interceptor adds
 * the window to the request itself.
 */
export function useAttributionRefetch(refetch: () => void) {
  const [attributionWindow] = useAttributionWindow();
  const firstRun = useRef(true);
  useEffect(() => {
    if (firstRun.current) {
      firstRun.current = false;
      return;
    }
    refetch();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attributionWindow]);
}
