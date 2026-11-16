/**
 * Unix SECONDS from a timestamp column that holds any of the three formats found in tenant
 * tables: Unix seconds, Unix milliseconds, or a YYYYMMDDHHMMSS number (system_event_processes
 * rows from the pipeline, and adv_applied_rule_logs harvest rows written before Nov 2026).
 * `col` is a trusted column expression, never user input.
 */
export function unixSecondsSql(col: string): string {
  return `(CASE
    WHEN ${col} >= 10000000000000 THEN UNIX_TIMESTAMP(STR_TO_DATE(CAST(${col} AS CHAR), '%Y%m%d%H%i%s'))
    WHEN ${col} >= 1000000000000 THEN FLOOR(${col} / 1000)
    ELSE ${col}
  END)`;
}

/** The smallest YYYYMMDDHHMMSS value: anything at or above it in a time column is that format. */
export const DATETIME_NUMBER_MIN = 10_000_000_000_000;
