export interface PaginationOptions<F> {
  filters: F;
  /** Stores the next filters and loads them. */
  reload: (next: F) => void;
  /** Scroll back to the top of the window first (pages that always did). */
  scrollToTop?: boolean;
}

type Paged = { page?: number; "per-page"?: number };

/**
 * The Pagination component's handlers: a page change keeps the page size, a page-size
 * change goes back to page 1.
 */
export function usePagination<F extends Paged>({ filters, reload, scrollToTop = false }: PaginationOptions<F>) {
  const scroll = () => {
    if (scrollToTop) window.scrollTo({ top: 0, behavior: "smooth" });
  };
  const onPageNo = (page: number) => {
    scroll();
    reload({ ...filters, page, "per-page": filters?.["per-page"] });
  };
  const onPerPage = (perPage: number) => {
    scroll();
    reload({ ...filters, page: 1, "per-page": perPage });
  };
  return { onPageNo, onPerPage };
}
