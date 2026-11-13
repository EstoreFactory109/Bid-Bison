/**
 * error-cause.util.ts
 *
 * Render an error together with everything wrapped inside it.
 *
 * Drizzle throws a DrizzleQueryError whose `message` is only the SQL text and the
 * bound parameters; the driver error that actually says what went wrong sits in
 * `cause`. Nothing logged that, so a failing query surfaced as a wall of column
 * names with no reason attached — "Failed query: select `id`, `stripe_id`, … from
 * `users` where `users`.`id` = ? params: 192,1" and nothing else. That message is
 * the same whether the table was missing, a column was unknown, the pool was
 * exhausted or the connection had dropped.
 *
 * mysql2's errors carry the parts that identify the fault — `code`
 * (ER_NO_SUCH_TABLE, ER_BAD_FIELD_ERROR, PROTOCOL_CONNECTION_LOST…), `errno` and
 * `sqlMessage` — so those are pulled out by name rather than left to
 * Error.prototype.toString, which drops them.
 */

interface DriverErrorLike {
  code?: unknown;
  errno?: unknown;
  sqlMessage?: unknown;
  sqlState?: unknown;
}

const MAX_DEPTH = 5;

function describeOne(err: unknown): string {
  if (err === null || err === undefined) return '';
  if (!(err instanceof Error)) return String(err);

  const d = err as unknown as DriverErrorLike;
  const parts: string[] = [];

  // The driver's own code is the most useful token in the whole chain, so it
  // leads. sqlMessage is preferred over message: on a mysql2 error the two are
  // usually the same, but sqlMessage is the server's wording.
  if (d.code) parts.push(String(d.code));
  const detail = d.sqlMessage ? String(d.sqlMessage) : err.message;
  if (detail) parts.push(detail);
  if (d.errno !== undefined && d.errno !== null) parts.push(`errno=${String(d.errno)}`);
  if (d.sqlState) parts.push(`sqlState=${String(d.sqlState)}`);

  return parts.join(' ') || err.name;
}

/**
 * A single line naming the error and each cause beneath it, outermost first.
 *
 * Truncated at MAX_DEPTH so a self-referential chain cannot spin, and the SQL
 * text of a Drizzle wrapper is collapsed to its first line — the query is already
 * known from the call site, while the cause is what is missing.
 */
export function describeError(err: unknown, depth = 0): string {
  if (depth >= MAX_DEPTH) return '…';

  const head = describeOne(err);
  const cause = err instanceof Error ? (err as { cause?: unknown }).cause : undefined;
  if (cause === undefined || cause === null) return head;

  // Keep the wrapper's first line only. A Drizzle message can run to several
  // hundred characters of column list, which buries the cause that follows it.
  const shortHead = head.split('\n')[0]!.slice(0, 300);
  return `${shortHead} ← caused by: ${describeError(cause, depth + 1)}`;
}

/** DB or network host unreachable: an infrastructure problem, not an app bug. */
export function isInfraFailure(message: string): boolean {
  return message.includes('ENOTFOUND') || message.includes('ECONNREFUSED');
}

/**
 * The tenant DB does not exist on this MySQL server (deleted, wrong server, never
 * provisioned). Not retryable: retrying burns connection attempts for nothing.
 */
export function isUnknownDatabase(message: string): boolean {
  return message.includes('Unknown database') || message.includes('ER_BAD_DB_ERROR');
}

/** The tenant DB or one of its tables is missing (failed or pending migration). Not retryable. */
export function isMissingTenantSchema(message: string): boolean {
  return isUnknownDatabase(message) || message.includes('ER_NO_SUCH_TABLE') || /Table '[^']+' doesn't exist/.test(message);
}
