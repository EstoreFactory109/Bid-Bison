import type { PaginationMeta } from '../types/advertising.types.js';

const MIN_PAGE_SIZE = 1;
const MAX_PAGE_SIZE = 500;
const DEFAULT_PAGE_SIZE = 20;

export function buildPagination(
  page: number | string | undefined,
  pageSize: number | string | undefined,
): { limit: number; offset: number; page: number } {
  const size = Math.min(
    Math.max(Number(pageSize) || DEFAULT_PAGE_SIZE, MIN_PAGE_SIZE),
    MAX_PAGE_SIZE,
  );
  const current = Math.max(Number(page) || 1, 1);
  return { limit: size, offset: (current - 1) * size, page: current };
}

export function buildPaginationMeta(page: number, limit: number, total: number): PaginationMeta {
  return {
    totalCount: total,
    page,
    page_size: limit,
    page_count: Math.ceil(total / limit) || 1,
  };
}

export function paginateInMemory<T>(items: T[], page: number, limit: number): T[] {
  const offset = (page - 1) * limit;
  return items.slice(offset, offset + limit);
}
