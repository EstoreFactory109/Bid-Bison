import { systemLogRepository } from '../repositories/system-log.repository.js';

export const systemLogService = {
  async getCentralLogs(dbName: string, query: Record<string, string | undefined>) {
    return systemLogRepository.getCentralLogs(dbName, {
      page:          query['page']          ? Number(query['page'])          : undefined,
      pageSize:      query['per_page']      ? Number(query['per_page'])      : undefined,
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
      pageSize:  query['per_page'] ? Number(query['per_page']) : undefined,
      eventType: query['event_type'],
      eventName: query['event_name'],
    });
  },

  async getDataScheduler(dbName: string, query: Record<string, string | undefined>) {
    return systemLogRepository.getDataScheduler(dbName, {
      page:     query['page']     ? Number(query['page'])     : undefined,
      pageSize: query['per_page'] ? Number(query['per_page']) : undefined,
      search:   query['search'],
    });
  },

  async getEventNameList(dbName: string) {
    return systemLogRepository.getEventNameList(dbName);
  },
};
