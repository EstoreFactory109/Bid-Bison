import { logger } from './logger.js';

/**
 * The message a 500 response may show the browser.
 *
 * Service errors written for people ("Campaign not found", Amazon's refusal reason)
 * pass through unchanged, so every page keeps showing what it shows today. Messages
 * that expose internals (SQL text and parameters from mysql2/drizzle, driver error
 * codes, network errors, JavaScript runtime errors) are replaced by `fallback`, and
 * the original is logged so nothing is lost for debugging.
 */
const INTERNAL_PATTERNS: readonly RegExp[] = [
  /Failed query:/i,
  /\bER_[A-Z_]+\b/,
  /\bsqlMessage\b|\bsqlState\b/i,
  /You have an error in your SQL syntax/i,
  /\b(SELECT|INSERT INTO|UPDATE|DELETE FROM)\b[\s\S]*\b(FROM|SET|VALUES|WHERE)\b/,
  /\bUnknown column\b|\bTable '[^']+' doesn't exist\b/i,
  /\b(ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|EPIPE|PROTOCOL_CONNECTION_LOST)\b/,
  /\bgetaddrinfo\b/i,
  /Cannot read propert(y|ies) of (undefined|null)/i,
  /\bis not a function\b|\bis not defined\b|\bis not iterable\b/i,
  /Unexpected token .* in JSON|is not valid JSON/i,
  /\bat [\w.<>]+ \(.*:\d+:\d+\)/, // stack frame
];

export function isInternalErrorMessage(message: string): boolean {
  return INTERNAL_PATTERNS.some((re) => re.test(message));
}

const DEFAULT_FALLBACK = 'Something went wrong. Please try again.';

/** `fallback` omitted = the old `String(err)` call sites: a thrown plain string still shows. */
export function clientErrorMessage(err: unknown, fallback?: string): string {
  const raw = err instanceof Error ? err.message : fallback === undefined ? String(err) : '';
  const safe = fallback ?? DEFAULT_FALLBACK;
  if (!raw) return safe;
  if (isInternalErrorMessage(raw)) {
    logger.error(`hidden from client (${safe}): ${raw}`);
    return safe;
  }
  return raw;
}
