/**
 * The admin Email Logs page: which email went to which user, and when.
 *
 * mail.service records a row for every user-facing send (team notifications are
 * not logged): 'sent' once SES accepts the message, 'failed' when the SMTP call
 * throws. Logging must never get in the way of sending, so every write here
 * swallows its own errors.
 */

import {
  emailLogRepository,
  type EmailLogListRow,
  type EmailLogStatus,
} from '../repositories/email-log.repository.js';
import { logger } from '../utils/logger.js';

/** Rows older than this are deleted by the nightly retention job. */
export const EMAIL_LOG_RETENTION_DAYS = 30;

const DELETE_CHUNK = 5_000;
const MAX_CHUNKS = 200;

const STATUSES: ReadonlySet<string> = new Set<EmailLogStatus>(['sent', 'failed']);

/** The Email Logs name of the lifecycle weekly report (flow 5). */
export const FLOW5_WEEKLY_EMAIL_NAME = 'Flow 5 · Weekly report';

/** 'flow2_email01' → 'Flow 2 · Email 01'; 'flow5_weekly…' → 'Flow 5 · Weekly report'. */
export function lifecycleEmailName(emailKey: string): string {
  const email = emailKey.match(/^flow(\d+)_email(\w+)$/);
  if (email) return `Flow ${email[1]} · Email ${email[2]}`;
  if (/^flow5_weekly/.test(emailKey)) return FLOW5_WEEKLY_EMAIL_NAME;
  return emailKey;
}

/** The single recipient address of a nodemailer `to`, or null when there is none or several. */
export function recipientOf(to: unknown): string | null {
  if (typeof to === 'string') return to.trim() || null;
  if (Array.isArray(to) && to.length === 1) return recipientOf(to[0]);
  if (to && typeof to === 'object' && 'address' in to) return recipientOf((to as { address: unknown }).address);
  return null;
}

/** Stored bodies above this are cut (MEDIUMTEXT holds 16 MB; no email here comes close). */
const MAX_BODY_CHARS = 2_000_000;

const escapeHtml = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The HTML the user got; a text-only email as escaped <pre>. Pure, for the tests. */
export function bodyOf(html: unknown, text: unknown): string | null {
  if (typeof html === 'string' && html.trim()) return html.slice(0, MAX_BODY_CHARS);
  if (typeof text === 'string' && text.trim()) {
    return `<pre style="white-space:pre-wrap;font-family:Arial,sans-serif;font-size:14px">${escapeHtml(text.slice(0, MAX_BODY_CHARS))}</pre>`;
  }
  return null;
}

function fromLine(from: unknown): string | null {
  if (typeof from === 'string') return from || null;
  if (from && typeof from === 'object' && 'address' in from) {
    const f = from as { name?: string; address?: string };
    return f.name ? `"${f.name}" <${f.address}>` : f.address ?? null;
  }
  return null;
}

function attachmentNamesOf(list: unknown): string | null {
  if (!Array.isArray(list) || !list.length) return null;
  return list.map((a) => String((a as { filename?: unknown })?.filename ?? 'attachment')).join(', ');
}

export const emailLogService = {
  /** One log with its stored body, for the View button. */
  async get(id: number) {
    return emailLogRepository.getById(id);
  },

  /** Logs one send, with what was sent (for the View button). Never throws. */
  async record(opts: {
    emailName: string; to: unknown; subject: unknown; ok: boolean; error?: unknown;
    from?: unknown; html?: unknown; text?: unknown; attachments?: unknown;
  }): Promise<void> {
    const recipient = recipientOf(opts.to);
    if (!recipient) return;
    try {
      await emailLogRepository.insert({
        recipient,
        emailName: opts.emailName,
        subject: typeof opts.subject === 'string' ? opts.subject : null,
        status: opts.ok ? 'sent' : 'failed',
        detail: opts.ok ? null : opts.error instanceof Error ? opts.error.message : opts.error ? String(opts.error) : null,
        sentAt: Math.floor(Date.now() / 1000),
        from: fromLine(opts.from),
        bodyHtml: bodyOf(opts.html, opts.text),
        attachmentNames: attachmentNamesOf(opts.attachments),
      });
    } catch (err) {
      logger.warn(`email-log: could not record "${opts.emailName}" to ${recipient}: ${(err as Error).message}`);
    }
  },

  /** The admin list, with query-string input already parsed. */
  async list(q: {
    search?: string;
    from?: number;
    to?: number;
    status?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ records: EmailLogListRow[]; pagination: { current_page: number; per_page: number; totalCount: number; total_pages: number } }> {
    const page = Math.max(1, Math.floor(q.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Math.floor(q.pageSize ?? 10) || 10));
    const { rows, total } = await emailLogRepository.list({
      search: q.search?.trim() || undefined,
      from: q.from,
      to: q.to,
      status: q.status && STATUSES.has(q.status) ? (q.status as EmailLogStatus) : undefined,
      page,
      pageSize,
    });
    return {
      records: rows,
      pagination: { current_page: page, per_page: pageSize, totalCount: total, total_pages: Math.ceil(total / pageSize) },
    };
  },

  /** Deletes rows past the retention window, in chunks. */
  async purgeExpired(now = Math.floor(Date.now() / 1000)): Promise<number> {
    const cutoff = now - EMAIL_LOG_RETENTION_DAYS * 86_400;
    let total = 0;
    for (let i = 0; i < MAX_CHUNKS; i++) {
      const n = await emailLogRepository.deleteOlderThan(cutoff, DELETE_CHUNK);
      total += n;
      if (n < DELETE_CHUNK) break;
    }
    return total;
  },
};
