import { useCallback, useRef } from "react";

/**
 * Responses can come back out of order when the seller clicks quickly (page 2, then page 3
 * before page 2 answered). Call `begin()` when a request starts and check the returned
 * `isLatest()` before using its answer: only the newest request may fill the page.
 */
export function useLatestRequest() {
  const seq = useRef(0);
  return useCallback(() => {
    const mine = ++seq.current;
    return () => mine === seq.current;
  }, []);
}
