export interface PaginationOptions<F> {
  filters: F;
  /** Stores the next filters and loads them. */
  reload: (next: F) => void;
  /** Scroll back to the top of the window first (pages that always did). */
  scrollToTop?: boolean;
  /** The filter holding the page size. Default "per-page" (a few admin lists use "per_page"). */
  perPageKey?: string;
}

type Paged = { page?: number } & Record<string, any>;

/**
 * The Pagination component's handlers: a page change keeps the page size, a page-size
 * change goes back to page 1.
 */
export function usePagination<F extends Paged>({
  filters,
  reload,
  scrollToTop = false,
  perPageKey = "per-page",
}: PaginationOptions<F>) {
  const scroll = () => {
    if (scrollToTop) window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const onPageNo = (page: number) => {
    scroll();
    reload({ ...filters, page, [perPageKey]: filters?.[perPageKey] });
  };
  const onPerPage = (perPage: number) => {
    scroll();
    reload({ ...filters, page: 1, [perPageKey]: perPage });
  };
  return { onPageNo, onPerPage };
}
