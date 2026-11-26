/**
 * Keeps the PDF report of every weekly email sent to a seller in Google Drive.
 *
 * Called by mail.service `send()` after SES accepted the email, for the names in
 * WEEKLY_EMAIL_NAMES. Only PDF attachments are saved; a weekly email without one (AI weekly
 * summary, lifecycle weekly report) saves nothing. Never in the way of sending: the caller
 * does not wait for it, and every failure is logged here, never thrown.
 *
 * Layout under the root folder (GOOGLE_DRIVE_WEEKLY_FOLDER_ID, or the app's own
 * "Bid Bison weekly emails" folder; see lib/google-drive.client.ts):
 *   Acme/                                   brand: company_name, else seller_name, else name
 *     2026-11-23 to 2026-11-29/             the 7 days the report covers (the days before it was sent)
 *       Amazon.com weekly report - 2026-11-23 to 2026-11-29.pdf
 *       Amazon.co.uk weekly report - 2026-11-23 to 2026-11-29.pdf
 *
 * A brand folder is found by appProperty `bbUserId`, so a renamed brand keeps its folder and
 * the folder is renamed to match. Two accounts with the same brand name: the second folder is
 * "Acme (user 245)". An address with no user row goes to "Unknown recipient". A PDF sent twice
 * (job retry) overwrites its copy.
 *
 * No Drive connection = nothing happens.
 */
import type { GoogleDriveClient } from '../lib/google-drive.client.js';
import { googleDriveClient } from './google-drive-connection.service.js';
import { userRepository } from '../repositories/user.repository.js';
import { FLOW5_WEEKLY_EMAIL_NAME, recipientOf } from './email-log.service.js';
import { TtlCache } from '../utils/memory-cache.util.js';
import { logger } from '../utils/logger.js';

/** The Email Logs (`logAs`) names of the weekly emails sent to sellers. */
export const WEEKLY_REPORT_EMAIL_NAME = 'Weekly report';
export const WEEKLY_PERFORMANCE_EMAIL_NAME = 'Weekly performance';
export const AI_WEEKLY_SUMMARY_EMAIL_NAME = 'AI weekly summary';

/** Emails whose PDF is copied to Drive. Add a name here to archive another email's PDF. */
export const WEEKLY_EMAIL_NAMES: ReadonlySet<string> = new Set([
  WEEKLY_REPORT_EMAIL_NAME,
  WEEKLY_PERFORMANCE_EMAIL_NAME,
  AI_WEEKLY_SUMMARY_EMAIL_NAME,
  FLOW5_WEEKLY_EMAIL_NAME,
]);

const USER_PROP = 'bbUserId';
const WEEK_PROP = 'bbWeek';
const UNKNOWN_KEY = 'unknown';
const MAX_NAME_CHARS = 180;
const DAY_MS = 24 * 60 * 60 * 1000;

type Drive = Pick<
  GoogleDriveClient,
  'isConfigured' | 'rootFolder' | 'findFolder' | 'folderNameTaken' | 'createFolder' | 'rename' | 'findOrCreateFolder' | 'putFile'
>;

export interface ArchivedEmail {
  emailName: string;
  to: unknown;
  subject: unknown;
  attachments?: unknown;
  /** What the PDF is, e.g. "Amazon.co.uk weekly report"; defaults to the email name. */
  label?: string;
  sentAt?: Date;
}

/** Drive allows almost any name; keep it readable and one line. */
export function cleanFileName(name: string): string {
  const cleaned = name
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/[/\\]/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
  return (cleaned || 'report').slice(0, MAX_NAME_CHARS).trim();
}

/** The 7 days a report sent at `sentAt` covers (the 7 days before it), as YYYY-MM-DD. */
export function reportWeek(sentAt: Date): { start: string; end: string } {
  const day = (offset: number) => new Date(sentAt.getTime() - offset * DAY_MS).toISOString().slice(0, 10);
  return { start: day(7), end: day(1) };
}

/** PDF attachments whose content is in memory. */
function pdfsOf(raw: unknown): Buffer[] {
  if (!Array.isArray(raw)) return [];
  const out: Buffer[] = [];
  for (const a of raw) {
    if (!a || typeof a !== 'object') continue;
    const { filename, content, contentType } = a as { filename?: unknown; content?: unknown; contentType?: unknown };
    const isPdf = contentType === 'application/pdf' || (typeof filename === 'string' && /\.pdf$/i.test(filename));
    if (isPdf && Buffer.isBuffer(content)) out.push(content);
  }
  return out;
}

export function createDriveArchive(drive: Drive) {
  const folders = new TtlCache<string>({ ttlMs: 6 * 60 * 60 * 1000, maxEntries: 5_000 });

  /** The brand folder for this recipient, renamed when the brand changed. */
  async function brandFolder(root: string, recipient: string | null): Promise<string> {
    const user = recipient ? await userRepository.findByEmail(recipient).catch(() => undefined) : undefined;
    const key = user ? String(user.id) : UNKNOWN_KEY;
    const brand = user
      ? cleanFileName(String(user.company_name || user.seller_name || user.name || user.email || `User ${user.id}`))
      : 'Unknown recipient';

    return folders.getOrLoad(`brand:${root}:${key}:${brand}`, async () => {
      const existing = await drive.findFolder(root, USER_PROP, key);
      if (existing) {
        // Renamed brand: follow it, unless that name already belongs to another account's folder.
        const current = existing.name === brand || existing.name === `${brand} (user ${key})`;
        if (!current) {
          const taken = await drive.folderNameTaken(root, brand);
          await drive.rename(existing.id, taken ? `${brand} (user ${key})` : brand);
        }
        return existing.id;
      }
      const name = user && (await drive.folderNameTaken(root, brand)) ? `${brand} (user ${user.id})` : brand;
      return drive.createFolder(name, root, { [USER_PROP]: key });
    });
  }

  return {
    isArchived(emailName: string | undefined): boolean {
      return Boolean(emailName && WEEKLY_EMAIL_NAMES.has(emailName));
    },

    /** Uploads the email's PDF report(s). Resolves false (logged) when nothing was saved. */
    async archiveEmail(mail: ArchivedEmail): Promise<boolean> {
      if (!WEEKLY_EMAIL_NAMES.has(mail.emailName)) return false;
      const pdfs = pdfsOf(mail.attachments);
      if (pdfs.length === 0) return false;
      if (!(await drive.isConfigured().catch(() => false))) return false;

      const recipient = recipientOf(mail.to);
      const week = reportWeek(mail.sentAt ?? new Date());
      const weekName = `${week.start} to ${week.end}`;
      const label = cleanFileName(mail.label || mail.emailName);

      try {
        const root = await drive.rootFolder();
        const brand = await brandFolder(root, recipient);
        const weekFolder = await folders.getOrLoad(`week:${brand}:${week.start}`, () =>
          drive.findOrCreateFolder(weekName, brand, WEEK_PROP, week.start),
        );
        for (const [i, pdf] of pdfs.entries()) {
          const suffix = pdfs.length > 1 ? ` (${i + 1})` : '';
          await drive.putFile(cleanFileName(`${label} - ${weekName}${suffix}`) + '.pdf', 'application/pdf', pdf, weekFolder);
        }
        logger.info(`drive-archive: saved "${label}" for ${recipient ?? 'unknown recipient'} (${weekName})`);
        return true;
      } catch (err) {
        logger.warn(`drive-archive: could not save "${label}" for ${recipient ?? 'unknown recipient'}: ${err instanceof Error ? err.message : String(err)}`);
        return false;
      }
    },
  };
}

export const driveArchive = createDriveArchive(googleDriveClient);
