import type { RowDataPacket } from 'mysql2';
import { getTenantPool } from '../lib/tenant-db.js';

// ── Pagination helper ──────────────────────────────────────────────────────

const DEFAULT_PAGE_SIZE = 20;
const MAX_PAGE_SIZE = 100;

function clampPage(p: number): number { return Math.max(1, p); }
function clampSize(s: number): number { return Math.min(Math.max(1, s), MAX_PAGE_SIZE); }

interface PagedResult<T> {
  records: T[];
  /** `totalCount` is what the client's pager reads (utils/pagination.util.ts shape). */
  pagination: { current_page: number; per_page: number; total: number; total_pages: number; totalCount: number };
}

// ── Types ──────────────────────────────────────────────────────────────────

export interface SystemEventProcess extends RowDataPacket {
  id: number;
  user_data_scheduler_id: number | null;
  event_date: string | null;
  event_name: string | null;
  event_type: string | null;
  event_status: string | null;
  event_details: string | null;
  priority: number | null;
  retry_count: number;
  is_dependent: number | null;
  execution_time: string | null;
  request_time: number | null;
  download_time: number | null;
  is_day_parting: number;
  marketplace_type: string | null;
  marketplace: string | null;
  marketplace_id: string | null;
  region: string | null;
  profile_id: string | null;
  status: number;
  note: string | null;
  created_at: number | null;
  updated_at: number | null;
}

export interface UserSystemEventLog extends RowDataPacket {
  id: number;
  system_event_process_id: number | null;
  event_name: string | null;
  event_type: string | null;
  error_code: string | null;
  error_message: string | null;
  error_data: string | null;
  ip_address: string | null;
  url: string | null;
  created_at: number | null;
  updated_at: number | null;
}

export interface UserDataScheduler extends RowDataPacket {
  id: number;
  event_process_type: string | null;
  event_type: string | null;
  event_name: string | null;
  event_label: string | null;
  previous_days: number;
  previous_status: string | null;
  update_daily_days: number;
  update_daily_status: string | null;
  request_delay: number;
  daily_frequency: number;
  frequency_status: string | null;
  daily_frequency_slots: string | null;
  sync_process: string | null;
  is_dependent: number | null;
  marketplace: string | null;
  marketplace_id: string | null;
  region: string | null;
  profile_id: string | null;
  status: number;
  created_at: number | null;
  updated_at: number | null;
}

// ── Repository ─────────────────────────────────────────────────────────────

export const systemLogRepository = {
  async getCentralLogs(
    dbName: string,
    opts: {
      page?: number;
      pageSize?: number;
      startDate?: string;
      endDate?: string;
      eventType?: string;
      eventStatus?: string;
      marketplace?: string;
      marketplaceId?: string;
      eventName?: string;
    },
  ): Promise<PagedResult<SystemEventProcess>> {
    const pool   = getTenantPool(dbName);
    const page   = clampPage(opts.page ?? 1);
    const size   = clampSize(opts.pageSize ?? DEFAULT_PAGE_SIZE);
    const offset = (page - 1) * size;

    const now         = new Date();
    const defaultEnd  = new Date(now.getTime() + 86400_000).toISOString().slice(0, 10);
    const defaultStart = new Date(now.getTime() - 30 * 86400_000).toISOString().slice(0, 10);

    const startDate = opts.startDate ?? defaultStart;
    const endDate   = opts.endDate   ?? defaultEnd;

    const conditions: string[] = ['event_date >= ? AND event_date <= ?'];
    const params: unknown[]    = [startDate, endDate];

    if (opts.eventType)    { conditions.push('event_type = ?');    params.push(opts.eventType); }
    if (opts.eventStatus)  { conditions.push('event_status = ?');  params.push(opts.eventStatus); }
    if (opts.marketplace)  { conditions.push('marketplace = ?');   params.push(opts.marketplace); }
    if (opts.marketplaceId) { conditions.push('marketplace_id = ?'); params.push(opts.marketplaceId); }
    if (opts.eventName)    { conditions.push('event_name = ?');    params.push(opts.eventName); }

    const where = conditions.join(' AND ');

    const [rows] = await pool.query<SystemEventProcess[]>(
      `SELECT * FROM system_event_processes WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, size, offset],
    );

    const [[countRow]] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM system_event_processes WHERE ${where}`,
      params,
    );

    const total = Number(countRow?.['total'] ?? 0);

    return {
      records: rows,
      pagination: {
        current_page: page,
        per_page:     size,
        total,
        total_pages:  Math.ceil(total / size),
        totalCount:   total,
      },
    };
  },

  async getSystemErrorLogs(
    dbName: string,
    opts: {
      page?: number;
      pageSize?: number;
      eventType?: string;
      eventName?: string;
    },
  ): Promise<PagedResult<UserSystemEventLog>> {
    const pool   = getTenantPool(dbName);
    const page   = clampPage(opts.page ?? 1);
    const size   = clampSize(opts.pageSize ?? DEFAULT_PAGE_SIZE);
    const offset = (page - 1) * size;

    const conditions: string[] = [];
    const params: unknown[]    = [];

    if (opts.eventType) { conditions.push('event_type = ?'); params.push(opts.eventType); }
    if (opts.eventName) { conditions.push('event_name = ?'); params.push(opts.eventName); }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [rows] = await pool.query<UserSystemEventLog[]>(
      `SELECT * FROM user_system_event_log ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
      [...params, size, offset],
    );

    const [[countRow]] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM user_system_event_log ${where}`,
      params,
    );

    const total = Number(countRow?.['total'] ?? 0);

    return {
      records: rows,
      pagination: {
        current_page: page,
        per_page:     size,
        total,
        total_pages:  Math.ceil(total / size),
        totalCount:   total,
      },
    };
  },

  async getDataScheduler(
    dbName: string,
    opts: {
      page?: number;
      pageSize?: number;
      search?: string;
    },
  ): Promise<PagedResult<UserDataScheduler>> {
    const pool   = getTenantPool(dbName);
    const page   = clampPage(opts.page ?? 1);
    const size   = clampSize(opts.pageSize ?? DEFAULT_PAGE_SIZE);
    const offset = (page - 1) * size;

    const conditions: string[] = [];
    const params: unknown[]    = [];

    if (opts.search) {
      conditions.push('(event_name LIKE ? OR event_label LIKE ? OR event_type LIKE ?)');
      const s = `%${opts.search}%`;
      params.push(s, s, s);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

    const [rows] = await pool.query<UserDataScheduler[]>(
      `SELECT * FROM user_data_scheduler ${where} ORDER BY id ASC LIMIT ? OFFSET ?`,
      [...params, size, offset],
    );

    const [[countRow]] = await pool.query<RowDataPacket[]>(
      `SELECT COUNT(*) AS total FROM user_data_scheduler ${where}`,
      params,
    );

    const total = Number(countRow?.['total'] ?? 0);

    return {
      records: rows,
      pagination: {
        current_page: page,
        per_page:     size,
        total,
        total_pages:  Math.ceil(total / size),
        totalCount:   total,
      },
    };
  },

  async getEventNameList(dbName: string): Promise<{ event_name: string; event_type: string }[]> {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      'SELECT DISTINCT event_name, event_type FROM system_event_processes WHERE event_name IS NOT NULL ORDER BY event_name',
    );
    return rows as { event_name: string; event_type: string }[];
  },
};
