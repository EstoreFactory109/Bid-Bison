import { useCallback, useEffect, useRef } from "react";

/**
 * Search as the seller types, not on Enter alone: once `key` (the search boxes' text, as
 * one comparable value) has stopped changing for `delay` ms, `onSearch` runs.
 *
 * Returns `markSearched(key)`: call it whenever a request already carries those terms
 * (Enter, a filter change, a reload) so the pending timer does not send a second,
 * identical request. The key the page opens with counts as searched: the first load has
 * already asked for it.
 */
export function useDebouncedSearch(key: string, onSearch: () => void, delay = 450) {
  const lastSearched = useRef(key);
  useEffect(() => {
    if (lastSearched.current === key) return;
    const timer = setTimeout(() => {
      // Re-checked inside the timer: pressing Enter searches at once and marks the key
      // while this timer is already in flight.
      if (lastSearched.current === key) return;
      lastSearched.current = key;
      onSearch();
    }, delay);
    return () => clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return useCallback((searched: string) => {
    lastSearched.current = searched;
  }, []);
}
