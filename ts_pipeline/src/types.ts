export interface UserRow {
  id: number;
  db_name: string;
  pending_reports: number;
  hostname: string | null;
  username: string | null;
  password: string | null;
}

export interface EventRow {
  id: number;
  event_date: Date;
  event_name: string;
  event_type: string;
  event_details: string | null;
  retry_count: number;
  marketplace: string;
  marketplace_id: string;
  profile_id: string | null;
  status: number;
}

export interface ParsedEventDetails {
  report_name?: string;
  campaign_type?: string;
  record_type?: string;
  report_id?: string;
  data_start_time?: string;
  data_end_time?: string;
  is_search_term?: boolean | number | string;
  /** Times Amazon answered this event with 429 (deferred without a retry). */
  throttled?: number;
  /** Unix seconds the report_id was saved (saveReportId): times the queue loop's status checks. */
  requested_at?: number;
  /** The range of the multi-day Ads report this day is part of (utils/advMultiDay.ts); unset = a report of its own. */
  range_start?: string;
  range_end?: string;
  /** This day's multi-day report failed: it is asked for on its own from now on. */
  single_day?: boolean;
  /** Its multi-day report could not be checked, downloaded or saved once: tried once more, then split. */
  save_retry?: boolean;
}

export interface SpCredentials {
  id: number;
  refresh_token: string;
  client_id: string;
  client_secret: string;
  secret_key: string;
  access_key: string;
  role_arn: string;
}

export interface AdvCredentials {
  id: number;
  refresh_token: string;
  client_id: string;
  client_secret: string;
  profile_id: string;
  access_token: string;
  access_token_expiry?: number;
  region: string;
}

export const SP_REPORT          = 'SP API Report';
export const ADVERTISING_REPORT = 'Advertising Report';
export const FINANCIAL_REPORT   = 'Financial API';
export const CATALOG_REPORT     = 'Catalog API';
export const SP_CREDENTIALS     = 'SP-API';
export const ADV_CREDENTIALS    = 'Advertising-API';
