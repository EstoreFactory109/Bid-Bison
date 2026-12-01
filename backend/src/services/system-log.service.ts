import { systemLogRepository } from '../repositories/system-log.repository.js';

/**
 * The page size the log pages ask for. The client sends `per-page` (as every report page does);
 * only `per_page` used to be read, so a page of 10 got 20 rows while the pager counted 10.
 */
export function pageSizeOf(query: Record<string, string | undefined>): number | undefined {
  const raw = query['per-page'] ?? query['per_page'];
  const n = Number(raw);
  return raw && Number.isFinite(n) && n > 0 ? n : undefined;
}

export const systemLogService = {
  async getCentralLogs(dbName: string, query: Record<string, string | undefined>) {
    return systemLogRepository.getCentralLogs(dbName, {
      page:          query['page']          ? Number(query['page'])          : undefined,
      pageSize:      pageSizeOf(query),
      startDate:     query['start_date'],
      endDate:       query['end_date'],
      eventType:     query['event_type'],
      eventStatus:   query['event_status'],
      marketplace:   query['marketplace'],
      marketplaceId: query['marketplace_id'],
      eventName:     query['event_name'],
    });
  },

  async getSystemErrorLogs(dbName: string, query: Record<string, string | undefined>) {
    return systemLogRepository.getSystemErrorLogs(dbName, {
      page:      query['page']     ? Number(query['page'])     : undefined,
      pageSize:  pageSizeOf(query),
      eventType: query['event_type'],
      eventName: query['event_name'],
    });
  },

  async getDataScheduler(dbName: string, query: Record<string, string | undefined>) {
    return systemLogRepository.getDataScheduler(dbName, {
      page:     query['page']     ? Number(query['page'])     : undefined,
      pageSize: pageSizeOf(query),
      search:   query['search'],
    });
  },

  async getEventNameList(dbName: string) {
    return systemLogRepository.getEventNameList(dbName);
  },
};
