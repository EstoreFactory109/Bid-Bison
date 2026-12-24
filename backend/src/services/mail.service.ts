import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';
import { generateUnsubscribeToken } from '../utils/unsubscribe-token.util.js';
import { generateClickToken, type ClickLinkType } from '../utils/click-track-token.util.js';
import { emailLogService, lifecycleEmailName } from './email-log.service.js';
import {
  driveArchive,
  WEEKLY_REPORT_EMAIL_NAME,
  WEEKLY_PERFORMANCE_EMAIL_NAME,
  AI_WEEKLY_SUMMARY_EMAIL_NAME,
} from './drive-archive.service.js';
import { escapeHtml as escHtml } from '../utils/html.util.js';
import { logger } from '../utils/logger.js';

const smtpHost     = process.env['SMTP_HOST']          ?? 'email-smtp.us-east-1.amazonaws.com';
const demoCalUrl   = process.env['DEMO_CALENDAR_URL']  ?? 'https://calendly.com/bidbison-support/30min';
const smtpPort = Number(process.env['SMTP_PORT'] ?? '587');
const smtpUser = process.env['SMTP_USER_NAME'];
const smtpPass = process.env['SMTP_PASSWORD'];
const appUrl    = process.env['APP_URL']  ?? 'https://members.bidbison.com/dashboard';
const apiUrl    = process.env['API_URL']  ?? 'https://api.bidbison.com';

// ─── Brand: every email is an eStore Factory email ───────────────────────────
//
// Sign-in, sign-up and billing all live on eStore Factory, so every email reads
// as coming from eStore Factory: the From and Reply-To address, the logo, the
// red and white look, the footer and the text. The product name is not shown
// anywhere a reader can see it (links may still point at the product's hosts).

/**
 * Sender address of every email: eStore Factory's no-reply address (ESF_FROM_EMAIL overrides it; it must be a verified
 * SES identity, the estorefactory.com domain with DKIM). The old SUPPORT_EMAIL is no longer read here.
 */
export const ESF_FROM_EMAIL = process.env['ESF_FROM_EMAIL']?.trim() || 'support@estorefactory.com';
const fromEmail = ESF_FROM_EMAIL;

/**
 * Where replies go (the Reply-To of every email that does not set its own; the support mail to the team replies to the
 * customer), and the contact address written in emails: eStore Factory's support inbox. ESF_REPLY_TO overrides it.
 */
export const ESF_REPLY_TO = process.env['ESF_REPLY_TO']?.trim() || 'support@estorefactory.com';
const contactEmail = ESF_REPLY_TO;

/** Display name on the From line of every email. */
export const FROM_NAME = 'eStore Factory';

/** The company line used in footers ("© eStore Factory"). */
export const BRAND_NAME = 'eStore Factory';

/** `"eStore Factory" <support@estorefactory.com>`; a caller may pass another display name (the founder notes). */
export function fromAddress(displayName: string = FROM_NAME): string {
  return `"${displayName.replace(/["\\\r\n]/g, '')}" <${fromEmail}>`;
}

// ─── The eStore Factory logo, sent inline with the email ─────────────────────
//
// The logo travels inside the message as an inline (CID) attachment, so it shows
// in Gmail and Outlook without hosting an image anywhere. Any HTML that
// references ESF_LOGO_SRC gets the attachment added by send().

export const ESF_LOGO_CID = 'esf-logo@estorefactory';
export const ESF_LOGO_SRC = `cid:${ESF_LOGO_CID}`;

// backend/assets/esf-logo.png, from src/services (tsx) and dist/services (build) alike.
const ESF_LOGO_PATH = fileURLToPath(new URL('../../assets/esf-logo.png', import.meta.url));
let esfLogoPng: Buffer | null = null;
try {
  esfLogoPng = readFileSync(ESF_LOGO_PATH);
} catch (err) {
  console.error(`[mail] eStore Factory logo not found at ${ESF_LOGO_PATH}; emails go out without it:`, err);
}

/** The inline attachment for the logo (null if the file is missing). */
export function esfLogoAttachment(): NonNullable<nodemailer.SendMailOptions['attachments']>[number] | null {
  if (!esfLogoPng) return null;
  return { filename: 'estorefactory-logo.png', content: esfLogoPng, contentType: 'image/png', cid: ESF_LOGO_CID, contentDisposition: 'inline' };
}

/** The logo image for an email header: 200px wide, left-aligned, or centred with `center`. */
export function esfLogoImg(opts: { center?: boolean; width?: number } = {}): string {
  const width = opts.width ?? 200;
  const margin = opts.center ? 'margin:0 auto;' : '';
  return `<img src="${ESF_LOGO_SRC}" width="${width}" alt="eStore Factory" style="display:block;${margin}width:${width}px;height:auto;border:0;outline:none;text-decoration:none;">`;
}

/** Header cell style: white, with the red eStore Factory line on top. */
const HEADER_CELL = 'background-color:#FFFFFF;border-top:4px solid #B3261E;border-bottom:1px solid #E5E7EB;border-radius:12px 12px 0 0;';

export function unsubscribeUrl(userId: string | number): string {
  return `${apiUrl}/api/v1/unsubscribe?token=${generateUnsubscribeToken(userId)}`;
}

/** Opt out of the weekly report only (spec: account updates have their own opt-out). */
export function weeklyUnsubscribeUrl(userId: string | number): string {
  return `${unsubscribeUrl(userId)}&list=weekly`;
}

/** The page where a user chooses which BidBison emails they get. */
export function emailPreferencesUrl(userId: string | number): string {
  return `${apiUrl}/api/v1/email-preferences?token=${generateUnsubscribeToken(userId)}`;
}

/**
 * Wraps a lifecycle-email CTA link in a click-tracking redirect. The actual
 * destination is never encoded in the URL — the redirect endpoint maps linkType
 * to a fixed, allowlisted destination server-side (see email-track.controller.ts).
 */
export function trackUrl(userId: string | number, linkType: ClickLinkType, sourceEmail: string): string {
  return `${apiUrl}/api/v1/email-track/click?token=${generateClickToken(userId, linkType, sourceEmail)}`;
}

// ─── Deliverability helpers ───────────────────────────────────────────────────

/** Convert HTML email to a clean plain-text fallback for multipart/alternative. */
function htmlToText(html: string): string {
  return html
    .replace(/<head[\s\S]*?<\/head>/gi, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>/gi, '\n\n')
    .replace(/<\/h[1-6]>/gi, '\n\n')
    .replace(/<\/tr>/gi, '\n')
    .replace(/<\/div>/gi, '\n')
    .replace(/<\/li>/gi, '\n')
    .replace(/<\/td>/gi, ' ')
    // anchors: show label + URL (skip mailto and same-text hrefs)
    .replace(/<a\s[^>]*href="([^"]*)"[^>]*>([\s\S]*?)<\/a>/gi, (_m, href, inner) => {
      const txt = inner.replace(/<[^>]+>/g, '').trim();
      return href && !href.startsWith('mailto:') && href !== txt ? `${txt} ( ${href} )` : txt;
    })
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&nbsp;/g, ' ').replace(/&#160;/g, ' ')
    .replace(/&mdash;/g, '-').replace(/&ndash;/g, '–').replace(/&rarr;/g, '→')
    .replace(/&rsquo;/g, "'").replace(/&ldquo;/g, '"').replace(/&rdquo;/g, '"')
    .replace(/&#8217;/g, "'").replace(/&#8230;/g, '...').replace(/&#8594;/g, '→')
    .replace(/&#169;/g, '©').replace(/&#183;/g, '·')
    .replace(/&#\d+;/g, '')   // strip remaining numeric entities (emoji etc.)
    .replace(/[ \t]+/g, ' ')
    .replace(/ \n/g, '\n').replace(/\n /g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

interface MailOptions extends nodemailer.SendMailOptions {
  /** When set, adds List-Unsubscribe + List-Unsubscribe-Post headers. */
  listUnsubUrl?: string;
  /**
   * The email's name on the admin Email Logs page. Set on every email sent to a
   * user; team notifications leave it out and are not logged.
   */
  logAs?: string;
  /** Google Drive copy only: what the attached PDF is, e.g. "Amazon.co.uk weekly report". */
  archiveLabel?: string;
}

/**
 * Thin wrapper around transporter.sendMail that:
 *  1. Auto-generates a plain-text alternative from HTML when none is provided
 *     (HTML-only messages score badly on spam filters).
 *  2. Adds RFC 8058 List-Unsubscribe headers for user-facing emails,
 *     as required by Gmail / Yahoo bulk-sender policy (Feb 2024).
 */
function addressesOf(to: unknown): string[] {
  const list = Array.isArray(to) ? to : [to];
  return list.flatMap((t) => {
    if (!t) return [];
    if (typeof t === 'object' && 'address' in (t as object)) return [String((t as { address: string }).address)];
    return String(t).split(',').map((x) => (x.match(/<([^>]+)>/)?.[1] ?? x).trim());
  }).filter(Boolean);
}

async function recipientIsDataOnly(to: unknown): Promise<boolean> {
  try {
    const { esfAccountRepository } = await import('../repositories/esf-account.repository.js');
    return await esfAccountRepository.anyDataOnlyEmail(addressesOf(to));
  } catch { return false; }
}

async function send(opts: MailOptions): Promise<nodemailer.SentMessageInfo> {
  const { listUnsubUrl, logAs, archiveLabel, ...base } = opts;

  if (base.html && !base.text) {
    base.text = htmlToText(String(base.html));
  }

  if (listUnsubUrl) {
    base.headers = {
      ...(base.headers as Record<string, string> | undefined ?? {}),
      'List-Unsubscribe':      `<${listUnsubUrl}>, <mailto:${contactEmail}?subject=unsubscribe>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    };
  }

  // Replies go to the eStore Factory support inbox unless the caller chose otherwise.
  if (!base.replyTo) base.replyTo = contactEmail;

  // The logo rides along as an inline attachment whenever the HTML shows it. The
  // Email Logs row and the Drive copy below keep the caller's own attachments only.
  const outgoing: nodemailer.SendMailOptions = { ...base };
  const logo = base.html && String(base.html).includes(ESF_LOGO_SRC) ? esfLogoAttachment() : null;
  if (logo) outgoing.attachments = [...(base.attachments ?? []), logo];

  if (!logAs) return transporter.sendMail(outgoing);

  // Backstop: a data-only account (eStore Factory's central fetch) is not a Bid Bison customer and never gets an email.
  if (await recipientIsDataOnly(base.to)) {
    logger.info(`mail: "${logAs}" not sent, recipient is a data-only account`);
    return { accepted: [], rejected: [], messageId: '', skipped: 'data_only' } as unknown as nodemailer.SentMessageInfo;
  }

  // Admin Email Logs: one row per user email, sent or failed.
  try {
    const info = await transporter.sendMail(outgoing);
    void emailLogService.record({ emailName: logAs, to: base.to, subject: base.subject, ok: true, from: base.from, html: base.html, text: base.text, attachments: base.attachments });
    // The PDF of weekly seller emails is also kept in Google Drive (no-op when Drive is not connected).
    if (driveArchive.isArchived(logAs)) {
      void driveArchive
        .archiveEmail({ emailName: logAs, to: base.to, subject: base.subject, attachments: base.attachments, label: archiveLabel })
        .catch((e: unknown) => console.error('[mail] drive archive failed:', e));
    }
    return info;
  } catch (err) {
    void emailLogService.record({ emailName: logAs, to: base.to, subject: base.subject, ok: false, error: err, from: base.from, html: base.html, text: base.text, attachments: base.attachments });
    throw err;
  }
}

// Comma-separated list of emails that receive new-user notifications
const NOTIFY_EMAILS = (process.env['NOTIFY_EMAILS'] ?? '')
  .split(',')
  .map(e => e.trim())
  .filter(Boolean);

/**
 * Pause switch for the two per-event team notifications — "someone signed up"
 * and "someone connected Amazon".
 *
 * ON by default: these are the normal behaviour, and an alert that goes missing
 * because a flag was left unset is worse than one that has to be turned off
 * deliberately. Set NOTIFY_SIGNUP_CONNECT=off (or false/0/no) to pause them
 * again; anything else, including leaving it unset, sends as usual. Neither email
 * is altered in any way by this — it only decides whether they go out.
 *
 * Scope is deliberately just these two. Every other team notification is
 * untouched: cancellations, the ~48h no-card alert, support mail, and the daily
 * ops digest — which lists each recent signup that has not connected Amazon or
 * has no card, so nobody loses sight of new accounts while these are paused.
 * Nothing sent to users changes either.
 */
const SIGNUP_CONNECT_NOTIFY_ENABLED = !['off', 'false', '0', 'no'].includes(
  String(process.env['NOTIFY_SIGNUP_CONNECT'] ?? '').trim().toLowerCase(),
);

const transporter = nodemailer.createTransport({
  host: smtpHost,
  port: smtpPort,
  secure: smtpPort === 465,
  auth: smtpUser && smtpPass ? { user: smtpUser, pass: smtpPass } : undefined,
  // nodemailer's defaults are 2 min to connect and 10 min of socket idle: a stuck SES
  // connection would hold an email worker that long. 30 s / 60 s is plenty for SES.
  connectionTimeout: 30_000,
  greetingTimeout: 30_000,
  socketTimeout: 60_000,
});

// ─── Lifecycle flow emails (config/lifecycle-flows.ts) ───────────────────────

export interface LifecycleMail {
  to: string;
  subject: string;
  /** Fully rendered template HTML (email-template.service). */
  html: string;
  /** Display name: "eStore Factory", or "Jimi from eStore Factory" for the founder notes. */
  fromName: string;
  replyTo?: string;
  /** Marketing and account emails carry List-Unsubscribe; transactional ones do not. */
  listUnsubUrl?: string;
  /** e.g. 'flow1_email02' — stamped in a header so a delivered message can be traced back. */
  emailKey: string;
}

/** Sends one rendered lifecycle email and returns the SMTP message id. Throws on failure. */
export async function sendLifecycleEmail(mail: LifecycleMail): Promise<string> {
  const headers: Record<string, string> = { 'X-BidBison-Email': mail.emailKey };
  // Optional: routes the message through an SES configuration set, which is
  // what publishes delivered / bounced / opened events for it.
  const configurationSet = process.env['SES_CONFIGURATION_SET'];
  if (configurationSet) headers['X-SES-CONFIGURATION-SET'] = configurationSet;

  const info = await send({
    from:         fromAddress(mail.fromName),
    to:           mail.to,
    logAs:        lifecycleEmailName(mail.emailKey),
    subject:      mail.subject,
    html:         mail.html,
    replyTo:      mail.replyTo,
    headers,
    listUnsubUrl: mail.listUnsubUrl,
  });
  console.log(`[mail] lifecycle ${mail.emailKey} sent to ${mail.to} - ${info.messageId}`);
  return String(info.messageId ?? '');
}

// ─── Sign-in / account emails ─────────────────────────────────────────────────
//
// Off: Bid Bison sends the sign-up code, its resend (auth.service) and the
// "verify your email" reminder (email-sequence worker) itself, branded as
// eStore Factory, so anyone who signs up on Bid Bison directly gets them.
// true leaves them to eStore Factory (the call sites log and skip). The
// forgot-password code is not behind this switch: a seller linked to eStore
// Factory gets none (signsInOnEsf, their password is on eStore Factory), every
// other account gets theirs.
export const AUTH_EMAILS_HANDLED_BY_ESF = false;

/** The one log line every skipped sign-in / account email writes. */
export function logAuthEmailSkipped(kind: string, email: string): void {
  console.log(`[mail] ${kind} for ${email} skipped: handled by eStore Factory`);
}

// ─── OTP email ────────────────────────────────────────────────────────────────

/**
 * The one-time code email: sign-up code and its resend (unless AUTH_EMAILS_HANDLED_BY_ESF),
 * and the forgot-password code of every account not linked to eStore Factory. The admin
 * "client invitation" (user-management.service) also uses it to deliver a link.
 */
export async function sendOtpEmail(email: string, otp: string): Promise<void> {
  try {
    const info = await send({
      from: fromAddress(),
      to: email,
      logAs: 'OTP verification',
      subject: 'Your eStore Factory verification code',
      text: `Your one-time verification code is ${otp}. It expires in 10 minutes.`,
    });
    console.log(`[mail] OTP email accepted by SMTP for ${email}, messageId: ${info.messageId}, response: ${info.response}`);
  } catch (err) {
    console.error(`[mail] Failed to send OTP email to ${email}:`, err);
    throw err;
  }
}

// ─── HTML template helpers ────────────────────────────────────────────────────

function welcomeEmailHtml(name: string): string {
  const firstName = name.split(' ')[0] ?? name;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Welcome to eStore Factory</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F5F5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

        <!-- Header -->
        <tr>
          <td style="${HEADER_CELL}padding:32px 40px;text-align:center;">
            ${esfLogoImg({ center: true })}
            <div style="margin-top:6px;font-size:12px;color:#6B7280;letter-spacing:1px;">Amazon Advertising Intelligence</div>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="background-color:#FFFFFF;padding:48px 40px;border-radius:0 0 12px 12px;">

            <!-- Checkmark icon -->
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr><td align="center" style="padding-bottom:28px;">
                <table cellpadding="0" cellspacing="0">
                  <tr><td style="width:64px;height:64px;background-color:#B3261E;border-radius:50%;text-align:center;vertical-align:middle;">
                    <svg width="30" height="30" viewBox="0 0 30 30" xmlns="http://www.w3.org/2000/svg" style="display:block;margin:17px auto 0;">
                      <path d="M6 15.5L12 22L24 10" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
                    </svg>
                  </td></tr>
                </table>
              </td></tr>
            </table>

            <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#1F2937;text-align:center;">Welcome, ${firstName}!</h1>
            <p style="margin:0 0 32px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">Your email is verified. You&#8217;re all set to start maximizing your Amazon advertising performance.</p>

            <hr style="border:none;border-top:1px solid #E5E7EB;margin:0 0 28px;">

            <!-- Feature list -->
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:36px;">
              <tr>
                <td style="padding:14px 0;border-bottom:1px solid #F5F5F5;">
                  <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Campaign Analytics</div>
                  <div style="font-size:13px;color:#4B5563;line-height:1.5;">Track performance across Sponsored Products, Brands &amp; Display in one place.</div>
                </td>
              </tr>
              <tr>
                <td style="padding:14px 0;border-bottom:1px solid #F5F5F5;">
                  <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Smart Bid Optimization</div>
                  <div style="font-size:13px;color:#4B5563;line-height:1.5;">Automated rules to improve ROAS and eliminate wasted ad spend.</div>
                </td>
              </tr>
              <tr>
                <td style="padding:14px 0;">
                  <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Daily Synced Data</div>
                  <div style="font-size:13px;color:#4B5563;line-height:1.5;">Reports refreshed nightly from the Amazon Advertising API, always up to date.</div>
                </td>
              </tr>
            </table>

            <!-- CTA button -->
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr><td align="center">
                <a href="${appUrl}" style="display:inline-block;background-color:#B3261E;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:700;padding:14px 44px;border-radius:8px;letter-spacing:0.2px;">Go to Dashboard &#8594;</a>
              </td></tr>
            </table>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding:24px 40px;text-align:center;">
            <p style="margin:0 0 6px;font-size:12px;color:#6B7280;line-height:1.6;">
              You received this because you signed up for eStore Factory.<br>
              Questions? Contact us at <a href="mailto:${contactEmail}" style="color:#B3261E;text-decoration:none;">${contactEmail}</a>
            </p>
            <p style="margin:0;font-size:11px;color:#9CA3AF;">&#169; ${BRAND_NAME} &#183; Amazon Advertising Intelligence</p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function notifyEmailHtml(name: string, userEmail: string, phone: string, joinedAt: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>New User Joined eStore Factory</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F5F5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

        <!-- Header -->
        <tr>
          <td style="${HEADER_CELL}padding:22px 40px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="vertical-align:middle;">${esfLogoImg()}</td>
                <td align="right" style="font-size:11px;color:#4B5563;text-transform:uppercase;letter-spacing:0.8px;vertical-align:middle;">Admin Notification</td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="background-color:#FFFFFF;padding:40px;border-radius:0 0 12px 12px;">

            <!-- Badge -->
            <table cellpadding="0" cellspacing="0" style="margin-bottom:22px;">
              <tr><td style="background-color:#FDE7E5;color:#B3261E;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
                &#43; New User Joined
              </td></tr>
            </table>

            <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1F2937;">A new user has joined eStore Factory</h1>
            <p style="margin:0 0 28px;font-size:14px;color:#4B5563;line-height:1.6;">The following user successfully verified their email and completed signup.</p>

            <!-- Info card -->
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:32px;overflow:hidden;">
              <tr>
                <td style="padding:18px 24px;border-bottom:1px solid #E5E7EB;background-color:#F9FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Name</div>
                  <div style="font-size:16px;font-weight:600;color:#1F2937;">${name}</div>
                </td>
              </tr>
              <tr>
                <td style="padding:18px 24px;border-bottom:1px solid #E5E7EB;background-color:#FFFFFF;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Email</div>
                  <a href="mailto:${userEmail}" style="font-size:16px;color:#B3261E;text-decoration:none;">${userEmail}</a>
                </td>
              </tr>
              <tr>
                <td style="padding:18px 24px;border-bottom:1px solid #E5E7EB;background-color:#F9FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Phone</div>
                  <div style="font-size:16px;color:#1F2937;">${phone}</div>
                </td>
              </tr>
              <tr>
                <td style="padding:18px 24px;background-color:#FFFFFF;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Joined</div>
                  <div style="font-size:16px;color:#1F2937;">${joinedAt}</div>
                </td>
              </tr>
            </table>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#6B7280;">Automated notification from the eStore Factory admin system.</p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ─── Welcome email (sent to newly verified user) ──────────────────────────────

export async function sendWelcomeEmail(email: string, name: string): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  try {
    const info = await send({
      from: fromAddress(),
      to: email,
      logAs: 'Welcome',
      subject: `Welcome to eStore Factory, ${firstName}!`,
      html: welcomeEmailHtml(name),
    });
    console.log(`[mail] Welcome email sent to ${email}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send welcome email to ${email}:`, err);
    throw err;
  }
}

// ─── Support contact (sent to NOTIFY_EMAILS list) ────────────────────────────

export async function sendSupportEmail(fromUserEmail: string, subject: string, message: string): Promise<void> {
  const safeEmail   = fromUserEmail.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const safeSubject = subject.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const safeMessage = message.replace(/</g, '&lt;').replace(/>/g, '&gt;');

  // ── Email 1: internal team notification ──────────────────────────────────
  if (NOTIFY_EMAILS.length) {
    const teamHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Support Request, eStore Factory</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F5F5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <tr>
          <td style="${HEADER_CELL}padding:22px 40px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="vertical-align:middle;">${esfLogoImg()}</td>
                <td align="right" style="font-size:11px;color:#4B5563;text-transform:uppercase;letter-spacing:0.8px;vertical-align:middle;">Support Request</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="background-color:#FFFFFF;padding:40px;border-radius:0 0 12px 12px;">
            <table cellpadding="0" cellspacing="0" style="margin-bottom:22px;">
              <tr><td style="background-color:#FEF2F2;color:#B3261E;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
                New Support Message
              </td></tr>
            </table>
            <h1 style="margin:0 0 24px;font-size:20px;font-weight:700;color:#1F2937;">${safeSubject}</h1>
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:28px;">
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #E5E7EB;background-color:#F9FAFB;border-radius:8px 8px 0 0;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:4px;">From</div>
                  <a href="mailto:${safeEmail}" style="font-size:15px;color:#B3261E;text-decoration:none;">${safeEmail}</a>
                </td>
              </tr>
              <tr>
                <td style="padding:20px 24px;background-color:#FFFFFF;border-radius:0 0 8px 8px;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:10px;">Message</div>
                  <div style="font-size:14px;color:#1F2937;line-height:1.7;white-space:pre-wrap;">${safeMessage}</div>
                </td>
              </tr>
            </table>
            <p style="margin:0;font-size:13px;color:#6B7280;">Reply directly to <a href="mailto:${safeEmail}" style="color:#B3261E;text-decoration:none;">${safeEmail}</a> to respond.</p>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#6B7280;">Automated notification from the eStore Factory support system.</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
    try {
      const info = await send({
        from:    fromAddress(),
        to:      NOTIFY_EMAILS,
        replyTo: fromUserEmail,
        subject: `[Support] ${subject}`,
        html:    teamHtml,
      });
      console.log(`[mail] Support email sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
    } catch (err) {
      console.error(`[mail] Failed to send support notification email:`, err);
      throw err;
    }
  }

  // ── Email 2: confirmation to the user ────────────────────────────────────
  const confirmHtml = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>We received your message, eStore Factory</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F5F5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

        <!-- Header -->
        <tr>
          <td style="${HEADER_CELL}padding:32px 40px;text-align:center;">
            ${esfLogoImg({ center: true })}
            <div style="margin-top:6px;font-size:12px;color:#6B7280;letter-spacing:1px;text-transform:uppercase;">Support</div>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="background-color:#FFFFFF;padding:48px 40px;border-radius:0 0 12px 12px;">

            <!-- Checkmark -->
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr><td align="center" style="padding-bottom:28px;">
                <table cellpadding="0" cellspacing="0">
                  <tr><td style="width:64px;height:64px;background-color:#B3261E;border-radius:50%;text-align:center;vertical-align:middle;">
                    <svg width="30" height="30" viewBox="0 0 30 30" xmlns="http://www.w3.org/2000/svg" style="display:block;margin:17px auto 0;">
                      <path d="M6 15.5L12 22L24 10" stroke="#FFFFFF" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
                    </svg>
                  </td></tr>
                </table>
              </td></tr>
            </table>

            <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;text-align:center;">We received your message</h1>
            <p style="margin:0 0 32px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">Our support team will review it and get back to you as soon as possible.</p>

            <hr style="border:none;border-top:1px solid #E5E7EB;margin:0 0 28px;">

            <!-- Message summary -->
            <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:8px;">Your message</div>
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:32px;">
              <tr>
                <td style="padding:14px 20px;border-bottom:1px solid #E5E7EB;background-color:#F9FAFB;border-radius:8px 8px 0 0;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:4px;">Subject</div>
                  <div style="font-size:14px;font-weight:600;color:#1F2937;">${safeSubject}</div>
                </td>
              </tr>
              <tr>
                <td style="padding:16px 20px;background-color:#FFFFFF;border-radius:0 0 8px 8px;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:8px;">Message</div>
                  <div style="font-size:14px;color:#1F2937;line-height:1.7;white-space:pre-wrap;">${safeMessage}</div>
                </td>
              </tr>
            </table>

            <!-- CTA -->
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr><td align="center">
                <a href="${appUrl}" style="display:inline-block;background-color:#B3261E;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:700;padding:14px 44px;border-radius:8px;letter-spacing:0.2px;">Go to Dashboard &#8594;</a>
              </td></tr>
            </table>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding:24px 40px;text-align:center;">
            <p style="margin:0 0 6px;font-size:12px;color:#6B7280;line-height:1.6;">
              You received this because you submitted a support request on eStore Factory.<br>
              Questions? Contact us at <a href="mailto:${contactEmail}" style="color:#B3261E;text-decoration:none;">${contactEmail}</a>
            </p>
            <p style="margin:0;font-size:11px;color:#9CA3AF;">&#169; ${BRAND_NAME} &#183; Amazon Advertising Intelligence</p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      fromUserEmail,
      logAs:   'Support request received',
      subject: `We received your message: ${subject}`,
      html:    confirmHtml,
    });
    console.log(`[mail] Support confirmation sent to ${fromUserEmail}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send support confirmation email:`, err);
    // Don't rethrow — confirmation failure shouldn't block the user's submission
  }
}

/** What the team email can say about the Amazon account itself (read from the saved credentials). */
export interface ConnectedAccountInfo {
  /** The Amazon brand / account name (credential_details.seller_name). */
  brand?: string | null;
  /** Amazon's account type: "seller" or "vendor" (Advertising profile accountInfo.type). */
  sellerType?: string | null;
}

/** "seller" -> "Seller", "vendor" -> "Vendor", anything else as Amazon wrote it, blank -> null. */
const accountTypeLabel = (t: string | null | undefined): string | null => {
  const v = (t ?? '').trim();
  if (!v) return null;
  return v.charAt(0).toUpperCase() + v.slice(1).toLowerCase();
};

function accountConnectedEmailHtml(
  name: string,
  userEmail: string,
  credentialType: string,
  marketplace: string,
  connectedAt: string,
  account: ConnectedAccountInfo = {},
): string {
  // credentialType is HOW it was connected (Seller Central OAuth, eStore Factory), not the kind
  // of Amazon account: it used to sit under "Account Type", so eStore Factory sign-ups read
  // "Account Type: eStore Factory" and no email named the brand (Dec 2026).
  const row = (label: string, value: string, shaded: boolean): string => `
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #E5E7EB;background-color:${shaded ? '#F9FAFB' : '#FFFFFF'};">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">${label}</div>
                  <div style="font-size:16px;font-weight:600;color:#1F2937;">${escHtml(value)}</div>
                </td>
              </tr>`;
  const brand = (account.brand ?? '').trim();
  const kind = accountTypeLabel(account.sellerType);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Amazon Account Connected, eStore Factory</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F5F5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <tr>
          <td style="${HEADER_CELL}padding:22px 40px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="vertical-align:middle;">${esfLogoImg()}</td>
                <td align="right" style="font-size:11px;color:#4B5563;text-transform:uppercase;letter-spacing:0.8px;vertical-align:middle;">Admin Notification</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="background-color:#FFFFFF;padding:40px;border-radius:0 0 12px 12px;">
            <table cellpadding="0" cellspacing="0" style="margin-bottom:22px;">
              <tr><td style="background-color:#DCFCE7;color:#166534;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
                &#10003; Account Connected
              </td></tr>
            </table>
            <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1F2937;">A user connected an Amazon account</h1>
            <p style="margin:0 0 28px;font-size:14px;color:#4B5563;line-height:1.6;">The following account was just connected on eStore Factory.</p>
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:32px;overflow:hidden;">
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #E5E7EB;background-color:#F9FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Name</div>
                  <div style="font-size:16px;font-weight:600;color:#1F2937;">${name}</div>
                </td>
              </tr>
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #E5E7EB;background-color:#FFFFFF;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Email</div>
                  <a href="mailto:${userEmail}" style="font-size:16px;color:#B3261E;text-decoration:none;">${userEmail}</a>
                </td>
              </tr>
${row('Brand', brand || 'Not known yet', true)}${row('Account Type', kind ?? 'Not known yet', false)}${row('Connected Through', credentialType, true)}
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #E5E7EB;background-color:#FFFFFF;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Marketplace</div>
                  <div style="font-size:16px;font-weight:600;color:#1F2937;">${marketplace}</div>
                </td>
              </tr>
              <tr>
                <td style="padding:16px 24px;background-color:#F9FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Connected At</div>
                  <div style="font-size:16px;color:#1F2937;">${connectedAt}</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#6B7280;">Automated notification from the eStore Factory admin system.</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ─── Account-connected notification (sent to NOTIFY_EMAILS list) ─────────────

export async function sendAccountConnectedNotification(
  name: string,
  email: string,
  credentialType: string,
  marketplace: string,
  account: ConnectedAccountInfo = {},
): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  if (!SIGNUP_CONNECT_NOTIFY_ENABLED) {
    // Logged rather than dropped silently, so a pause nobody remembers turning on
    // is visible in the logs instead of looking like a broken notification.
    console.log(
      `[mail] Account-connected notification PAUSED by NOTIFY_SIGNUP_CONNECT=off, ` +
      `${name} <${email}> connected ${credentialType} for ${marketplace}`,
    );
    return;
  }
  const connectedAt = new Date().toLocaleString('en-IN', {
    timeZone:  'Asia/Kolkata',
    dateStyle: 'long',
    timeStyle: 'short',
  }) + ' IST';
  try {
    const info = await send({
      from:    fromAddress(),
      to:      NOTIFY_EMAILS,
      subject: `[${credentialType}] ${name} connected ${marketplace}, eStore Factory`,
      html:    accountConnectedEmailHtml(name, email, credentialType, marketplace, connectedAt, account),
    });
    console.log(`[mail] Account-connected notification sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send account-connected notification:`, err);
    throw err;
  }
}

// ─── Sequence email helpers ───────────────────────────────────────────────────

function sequenceBase(title: string, body: string, unsubUrl?: string): string {
  const unsubBanner = unsubUrl
    ? `<tr>
        <td style="background-color:#FEF2F2;border-bottom:1px solid #F8D3D0;padding:14px 40px;text-align:center;">
          <p style="margin:0;font-size:14px;color:#4B5563;line-height:1.5;">
            Don&rsquo;t want to receive these emails?&nbsp;
            <a href="${unsubUrl}" style="color:#CF2A21;font-weight:700;text-decoration:underline;font-size:14px;">Unsubscribe here</a>
          </p>
        </td>
      </tr>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F5F5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <tr>
          <td style="${HEADER_CELL}padding:28px 40px;text-align:center;">
            ${esfLogoImg({ center: true })}
            <div style="margin-top:4px;font-size:11px;color:#6B7280;letter-spacing:1px;">Amazon Advertising Intelligence</div>
          </td>
        </tr>
        ${unsubBanner}
        <tr>
          <td style="background-color:#FFFFFF;padding:44px 40px;border-radius:0 0 12px 12px;">
            ${body}
          </td>
        </tr>
        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0 0 4px;font-size:12px;color:#6B7280;line-height:1.6;">
              Questions? Reply to this email or contact us at <a href="mailto:${contactEmail}" style="color:#B3261E;text-decoration:none;">${contactEmail}</a>
            </p>
            <p style="margin:0;font-size:11px;color:#9CA3AF;">&#169; ${BRAND_NAME} &#183; Amazon Advertising Intelligence</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function ctaButton(text: string, url: string): string {
  return `<table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center">
    <a href="${url}" style="display:inline-block;background-color:#B3261E;color:#FFFFFF;text-decoration:none;font-size:15px;font-weight:700;padding:14px 44px;border-radius:8px;letter-spacing:0.2px;">${text}</a>
  </td></tr></table>`;
}

function demoBlock(userId?: string | number, sourceEmail?: string): string {
  const url = userId != null && sourceEmail
    ? trackUrl(userId, 'call_booking', sourceEmail)
    : demoCalUrl;
  return `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #F8D3D0;border-radius:8px;background-color:#FEF2F2;margin-top:28px;">
  <tr><td style="padding:20px 24px;">
    <div style="font-size:13px;font-weight:700;color:#B3261E;margin-bottom:6px;">Book a 30-minute call</div>
    <p style="margin:0 0 14px;font-size:13px;color:#4B5563;line-height:1.6;">Want a walkthrough of the platform or help getting the most out of eStore Factory? Our team is available for a quick call.</p>
    <a href="${url}" style="display:inline-block;background-color:#B3261E;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:700;padding:10px 28px;border-radius:6px;">Schedule a Call</a>
  </td></tr>
</table>`;
}

// ─── Welcome: account connected ───────────────────────────────────────────────

export async function sendWelcomeConnectedEmail(email: string, name: string, userId?: string | number): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const body = `
    <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#1F2937;text-align:center;">Welcome to eStore Factory, ${firstName}!</h1>
    <p style="margin:0 0 28px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">Your Amazon accounts are connected and your first data sync is underway. Here&#8217;s what happens next.</p>
    <hr style="border:none;border-top:1px solid #E5E7EB;margin:0 0 24px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:32px;">
      <tr><td style="padding:12px 0;border-bottom:1px solid #F5F5F5;">
        <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Accounts linked</div>
        <div style="font-size:13px;color:#4B5563;line-height:1.5;">Seller Central and Advertising API are both connected.</div>
      </td></tr>
      <tr><td style="padding:12px 0;border-bottom:1px solid #F5F5F5;">
        <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Data syncing now</div>
        <div style="font-size:13px;color:#4B5563;line-height:1.5;">Your first full sync typically takes a few hours. Your dashboard will populate as data arrives.</div>
      </td></tr>
      <tr><td style="padding:12px 0;">
        <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Bid automation ready</div>
        <div style="font-size:13px;color:#4B5563;line-height:1.5;">Set up rules to automate bids and stop wasted ad spend, no coding required.</div>
      </td></tr>
    </table>
    ${ctaButton('Go to Dashboard &#8594;', appUrl)}
    ${demoBlock()}`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Welcome (connected)',
      subject:      `Welcome, ${firstName}, your Amazon accounts are connected!`,
      html:         sequenceBase('Welcome to eStore Factory', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] welcome-connected sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] welcome-connected failed for ${email}:`, err);
    throw err;
  }
}

// ─── Welcome: account NOT yet connected ──────────────────────────────────────

export async function sendWelcomeNotConnectedEmail(email: string, name: string, userId?: string | number): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const connectUrl = appUrl.replace('/dashboard', '/onboarding-user');
  const body = `
    <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#1F2937;text-align:center;">Welcome to eStore Factory, ${firstName}!</h1>
    <p style="margin:0 0 28px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">Your account is ready. One step left, connect your Amazon accounts to start seeing your data.</p>
    <hr style="border:none;border-top:1px solid #E5E7EB;margin:0 0 24px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:28px;">
      <tr><td style="padding:20px 24px;">
        <div style="font-size:13px;font-weight:700;color:#1F2937;margin-bottom:8px;">Connect two things:</div>
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:8px 0;border-bottom:1px solid #F5F5F5;font-size:13px;color:#4B5563;line-height:1.5;">
            <strong style="color:#1F2937;">1. Amazon Seller Central</strong>, for sales, orders, and inventory data
          </td></tr>
          <tr><td style="padding:8px 0;font-size:13px;color:#4B5563;line-height:1.5;">
            <strong style="color:#1F2937;">2. Amazon Advertising API</strong>, for campaign metrics and bid automation
          </td></tr>
        </table>
      </td></tr>
    </table>
    ${ctaButton('Connect Amazon Accounts &#8594;', connectUrl)}
    ${demoBlock()}`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Welcome (not connected)',
      subject:      `${firstName}, one step left, connect your Amazon accounts`,
      html:         sequenceBase('Connect Your Amazon Accounts', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] welcome-not-connected sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] welcome-not-connected failed for ${email}:`, err);
    throw err;
  }
}

// ─── Follow-up emails (day 1 / 2 / 3) ────────────────────────────────────────

const FOLLOWUP_COPY: Record<1 | 2 | 3, { subject: string; headline: string; body: string }> = {
  1: {
    subject: `Still with you, connect your Amazon accounts to get started`,
    headline: `Don't leave your data on the table`,
    body: `Connecting takes less than 5 minutes. Once you link Seller Central and Advertising API, eStore Factory starts pulling in your campaign performance, sales, and inventory data automatically.`,
  },
  2: {
    subject: `Your eStore Factory dashboard is ready, pick up where you left off`,
    headline: `Your competitors aren't waiting`,
    body: `Sellers who use automated bid rules and daily performance tracking cut wasted spend by an average of 30%. Your dashboard is ready, it just needs your Amazon accounts to bring it to life.`,
  },
  3: {
    subject: `Last nudge from us, need help connecting?`,
    headline: `Need a hand getting set up?`,
    body: `If you hit any roadblocks connecting your Amazon accounts, our team is happy to walk you through it live. Book a 30-minute setup call and we'll get you sorted in one session.`,
  },
};

export async function sendFollowUpEmail(email: string, name: string, num: 1 | 2 | 3, userId?: string | number): Promise<void> {
  const firstName  = name.split(' ')[0] ?? name;
  const copy       = FOLLOWUP_COPY[num];
  const connectUrl = appUrl.replace('/dashboard', '/onboarding-user');
  const body = `
    <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;">${copy.headline}</h1>
    <p style="margin:0 0 28px;font-size:15px;color:#4B5563;line-height:1.7;">Hi ${firstName}, ${copy.body}</p>
    ${ctaButton('Connect Amazon Accounts &#8594;', connectUrl)}
    ${num === 3 ? demoBlock() : `<p style="margin:28px 0 0;font-size:13px;color:#6B7280;text-align:center;">Need help? <a href="${demoCalUrl}" style="color:#B3261E;text-decoration:none;">Book a setup call</a></p>`}`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   `Follow-up #${num}`,
      subject:      copy.subject,
      html:         sequenceBase('eStore Factory, Action Needed', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] followup-${num} sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] followup-${num} failed for ${email}:`, err);
    throw err;
  }
}

// ─── Lifecycle sequence: Email 1-6 ────────────────────────────────────────────
// Replaces the old signup-check/welcome-connected/welcome-not-connected/followup
// flow above (kept in place, unused by new code, for the in-flight-job deprecation
// window — see email-sequence.worker.ts). Email1 is sent immediately at signup,
// unconditionally; Email2-4 self-gate on connection/engagement state at fire time;
// Email5/6 are triggered from the connect flow, not from signup.

// Email 1 — sent immediately at signup, unconditional on connection status.
export async function sendConnectNudgeEmail(email: string, name: string, userId: string | number): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const connectUrl = trackUrl(userId, 'connect', 'email1');
  const sampleUrl = trackUrl(userId, 'sample_data', 'email1');
  const body = `
    <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#1F2937;text-align:center;">You're in, ${firstName}!</h1>
    <p style="margin:0 0 28px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">Before you do anything else, there's one step that unlocks everything: connecting your Amazon Ads account.</p>
    <p style="margin:0 0 20px;font-size:14px;color:#4B5563;line-height:1.7;">It's read-only, we optimize your bids, we don't touch anything else, and you can revoke access in two clicks whenever you want.</p>
    ${ctaButton('Connect your account &#8594;', connectUrl)}
    <p style="margin:28px 0 0;font-size:13px;color:#6B7280;text-align:center;">Not ready to connect? <a href="${sampleUrl}" style="color:#B3261E;text-decoration:none;font-weight:600;">Explore with sample data &#8594;</a></p>`;
  try {
    // Transactional, not marketing (spec Stage 1) — deliberately sent WITHOUT the
    // List-Unsubscribe headers and unsubscribe banner that emails 2-4/6 carry.
    // Those are RFC 8058 bulk-mail markers: they tell Gmail "this is a mailing
    // list", which files the message under Promotions/Spam instead of Primary.
    // The OTP email has neither and reliably reaches Primary. This message is a
    // direct response to the user's own signup action, so it belongs in the same
    // transactional class. The genuine marketing nudges keep their unsubscribe.
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Email 1 · Connect nudge',
      subject: `You're in. One step left to see eStore Factory actually work`,
      html:    sequenceBase('Connect Your Amazon Account', body),
    });
    console.log(`[mail] connect-nudge (email1) sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] connect-nudge (email1) failed for ${email}:`, err);
    throw err;
  }
}

// Email 2 — sent at 24h if still not connected. Copy varies by whether the user
// clicked the "sample data" link (curious-but-not-convinced) vs. did nothing at all.
export async function sendTrustObjectionEmail(
  email: string,
  name: string,
  userId: string | number,
  variant: 'clicked_sample' | 'no_click',
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const connectUrl = trackUrl(userId, 'connect', 'email2');
  const intro = variant === 'clicked_sample'
    ? `Looks like you checked out the sample data, glad you did. Here&rsquo;s what connecting your real account actually looks like.`
    : `Noticed you signed up but haven&rsquo;t connected your Amazon Ads account yet. Totally normal, handing over access to any tool feels like a bigger step than signing up.`;
  const body = `
    <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;">Quick question about connecting your account</h1>
    <p style="margin:0 0 20px;font-size:15px;color:#4B5563;line-height:1.7;">Hey ${firstName}, ${intro}</p>
    <p style="margin:0 0 12px;font-size:14px;font-weight:700;color:#1F2937;">Here's the short version of why it's safe:</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px;">
      <tr><td style="padding:8px 0;border-bottom:1px solid #F5F5F5;font-size:13px;color:#4B5563;line-height:1.5;">
        <strong style="color:#1F2937;">Read-only.</strong> We can't touch your listings, inventory, or customer data.
      </td></tr>
      <tr><td style="padding:8px 0;border-bottom:1px solid #F5F5F5;font-size:13px;color:#4B5563;line-height:1.5;">
        <strong style="color:#1F2937;">Revoke anytime.</strong> Disconnect in one click, any time.
      </td></tr>
      <tr><td style="padding:8px 0;font-size:13px;color:#4B5563;line-height:1.5;">
        <strong style="color:#1F2937;">Amazon Solution Provider Portal.</strong> You'll see us listed as an authorized partner, not some random app.
      </td></tr>
    </table>
    ${ctaButton('Connect now &#8594;', connectUrl)}
    <p style="margin:28px 0 0;font-size:13px;color:#6B7280;text-align:center;">If something specific is holding you back, just reply and tell me. I read these.</p>`;
  try {
    const info = await send({
      from:         fromAddress(),
      to:           email,
      logAs:        'Email 2 · Trust objection',
      subject:      `Quick question about connecting your account`,
      html:         sequenceBase('Connecting Your Amazon Account', body, unsubscribeUrl(userId)),
      listUnsubUrl: unsubscribeUrl(userId),
    });
    console.log(`[mail] trust-objection (email2, ${variant}) sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] trust-objection (email2) failed for ${email}:`, err);
    throw err;
  }
}

// Email 3 — sent at 48-72h, only to users who are still not connected AND showed
// engagement (clicked something in Email1/2). Offers a live 15-min call.
export async function sendLiveCallOfferEmail(email: string, name: string, userId: string | number): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const bookUrl = trackUrl(userId, 'call_booking', 'email3');
  const body = `
    <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;">Want to walk through it live instead?</h1>
    <p style="margin:0 0 24px;font-size:15px;color:#4B5563;line-height:1.7;">Hey ${firstName}, since you've been exploring, I'm happy to do this live if that's easier: 15 minutes, screen share, you connect while I'm there answering whatever comes up.</p>
    ${ctaButton('Grab a 15-min slot &#8594;', bookUrl)}
    <p style="margin:24px 0 0;font-size:13px;color:#6B7280;text-align:center;">No pressure if not, just wanted the door open.</p>`;
  try {
    const info = await send({
      from:         fromAddress(),
      to:           email,
      logAs:        'Email 3 · Live call offer',
      subject:      `Want to walk through it live instead?`,
      html:         sequenceBase('Let\'s Connect Your Account Together', body, unsubscribeUrl(userId)),
      listUnsubUrl: unsubscribeUrl(userId),
    });
    console.log(`[mail] live-call-offer (email3) sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] live-call-offer (email3) failed for ${email}:`, err);
    throw err;
  }
}

// Email 4 — sent at 5-7 days, only to users with ZERO engagement the whole time.
// Lowest-effort ask — no call offer, that's the wrong ask for a cold lead.
export async function sendFinalNudgeEmail(email: string, name: string, userId: string | number): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const connectUrl = trackUrl(userId, 'connect', 'email4');
  const body = `
    <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;">Still want in? (closing this loop)</h1>
    <p style="margin:0 0 20px;font-size:15px;color:#4B5563;line-height:1.7;">Hey ${firstName}, haven't heard from you since you signed up, so I'll keep this short. If eStore Factory isn't the right fit right now, no worries at all.</p>
    <p style="margin:0 0 24px;font-size:15px;color:#4B5563;line-height:1.7;">If it is, connecting takes under 2 minutes and you'll see your account's live data immediately.</p>
    ${ctaButton('Connect now &#8594;', connectUrl)}
    <p style="margin:24px 0 0;font-size:13px;color:#6B7280;text-align:center;">If you want to tell me why you haven't yet, hit reply. Always looking to fix what's actually broken.</p>`;
  try {
    const info = await send({
      from:         fromAddress(),
      to:           email,
      logAs:        'Email 4 · Final nudge',
      subject:      `Still want in? (closing this loop)`,
      html:         sequenceBase('One Last Thing', body, unsubscribeUrl(userId)),
      listUnsubUrl: unsubscribeUrl(userId),
    });
    console.log(`[mail] final-nudge (email4) sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] final-nudge (email4) failed for ${email}:`, err);
    throw err;
  }
}

// Email 5 — sent immediately (within minutes) when the user fully connects.
// headline = the one live structural insight computed by structural-insight.service.ts,
// or a generic fallback when nothing concrete was found.
export async function sendConnectedInsightEmail(
  email: string,
  name: string,
  userId: string | number,
  insight: { headline: string; detail: string } | null,
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const insightBlock = insight
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:28px;">
        <tr><td style="padding:20px 24px;">
          <div style="font-size:13px;font-weight:700;color:#1F2937;margin-bottom:6px;">${insight.headline}</div>
          <div style="font-size:13px;color:#4B5563;line-height:1.6;">${insight.detail}</div>
        </td></tr>
      </table>`
    : `<p style="margin:0 0 28px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">Your dashboard is ready to explore.</p>`;
  const body = `
    <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#1F2937;text-align:center;">You're connected, ${firstName}!</h1>
    ${insightBlock}
    ${ctaButton('See the full breakdown &#8594;', appUrl)}
    <p style="margin:28px 0 0;font-size:14px;color:#4B5563;line-height:1.7;">Two things worth doing in the next few days:</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-top:8px;">
      <tr><td style="padding:6px 0;font-size:13px;color:#4B5563;">1. Review the bid recommendations on your top campaign</td></tr>
      <tr><td style="padding:6px 0;font-size:13px;color:#4B5563;">2. Set your target ACoS so automation kicks in</td></tr>
    </table>
    <p style="margin:24px 0 0;font-size:13px;color:#6B7280;">Reply if anything looks off, I'll personally check it.</p>`;
  try {
    // Transactional, same class as Email 1: a direct confirmation of an action the
    // user just took (connecting their account), carrying their own account data.
    // Sent without List-Unsubscribe headers / unsubscribe banner so it reaches the
    // Primary inbox — this is the aha-moment email, so placement matters most here.
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Email 5 · Connected insight',
      subject: `Your account is connected. Here's what we found already`,
      html:    sequenceBase('Your Account Is Connected', body),
    });
    console.log(`[mail] connected-insight (email5) sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] connected-insight (email5) failed for ${email}:`, err);
    throw err;
  }
}

// Email 6 — sent when the user has been fully connected for 3-5 days with no
// login. Plain dashboard link — no click-tracking needed, the user's already connected.
export async function sendInactiveLoginEmail(email: string, name: string, userId: string | number): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const body = `
    <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;">Did the numbers make sense?</h1>
    <p style="margin:0 0 24px;font-size:15px;color:#4B5563;line-height:1.7;">Hey ${firstName}, you connected a few days ago and haven't been back since. Wanted to check whether the recommendations we surfaced made sense, or whether something in the dashboard was confusing.</p>
    ${ctaButton('Log back in &#8594;', appUrl)}
    <p style="margin:24px 0 0;font-size:13px;color:#6B7280;text-align:center;">If it's confusing, tell me where and I'll walk you through it directly.</p>`;
  try {
    const info = await send({
      from:         fromAddress(),
      to:           email,
      logAs:        'Email 6 · Inactive login',
      subject:      `Did the numbers make sense?`,
      html:         sequenceBase('Checking In', body, unsubscribeUrl(userId)),
      listUnsubUrl: unsubscribeUrl(userId),
    });
    console.log(`[mail] inactive-login (email6) sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] inactive-login (email6) failed for ${email}:`, err);
    throw err;
  }
}

// ─── Trial ending (Stripe fires trial_will_end ~3 days out) ──────────────────

/**
 * Transactional billing notice — no unsubscribe header, since losing access
 * without warning is worse than an unwanted email.
 */
/** What the AI has done on the account, as the emails state it. Every field is a real count. */
export interface AiEmailStats {
  checks: number;
  keywordsManaged: number;
  currency: string;
  savedAmount: number;
  savedTerms: number;
  foundKeywords: number;
  /** Null until enough results are in to mean something. */
  successRate: number | null;
}

/** The "here is what your AI has done so far" panel. Empty string when there is nothing true to say. */
export function aiResultsBlock(a: AiEmailStats | null | undefined): string {
  if (!a || a.checks < 1) return '';
  const rows: string[] = [
    `<b>${a.checks.toLocaleString('en-US')}</b> check${a.checks === 1 ? '' : 's'} of your account, every 48 hours`,
  ];
  if (a.keywordsManaged > 0) rows.push(`<b>${a.keywordsManaged.toLocaleString('en-US')}</b> keywords under watch`);
  if (a.savedAmount > 0) rows.push(`<b>${a.currency}${Math.round(a.savedAmount).toLocaleString('en-US')}</b> of wasted spend stopped (${a.savedTerms} search term${a.savedTerms === 1 ? '' : 's'} blocked)`);
  if (a.foundKeywords > 0) rows.push(`<b>${a.foundKeywords}</b> new profitable keyword${a.foundKeywords === 1 ? '' : 's'} found and added`);
  if (a.successRate != null) rows.push(`<b>${a.successRate}%</b> of its bid changes have worked so far`);
  return `
    <div style="background:#F0FDF4;border:1px solid #BBF7D0;border-radius:10px;padding:16px 18px;margin:0 0 24px;">
      <div style="font-size:11px;font-weight:700;color:#166534;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px;">What your AI has done so far</div>
      ${rows.map((r) => `<div style="font-size:14px;color:#14532D;line-height:1.8;">&#10003; ${r}</div>`).join('')}
    </div>`;
}

export async function sendTrialEndingEmail(
  email: string,
  name: string,
  daysLeft: number,
  hasPaymentMethod: boolean,
  ai?: AiEmailStats | null,
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const billingUrl = `${appUrl.replace(/\/dashboard\/?$/, '')}/subscription-plan`;
  const dayLabel = daysLeft === 1 ? 'tomorrow' : `in ${daysLeft} days`;

  const body = hasPaymentMethod
    ? `
    <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;">Your free trial ends ${dayLabel}</h1>
    <p style="margin:0 0 24px;font-size:15px;color:#4B5563;line-height:1.7;">Hey ${firstName}, your free trial wraps up ${dayLabel} and your subscription will start automatically, nothing for you to do. You can review or change your plan any time.</p>
    ${aiResultsBlock(ai)}
    ${ctaButton('Review my plan &#8594;', billingUrl)}
    <p style="margin:24px 0 0;font-size:13px;color:#6B7280;text-align:center;">Want to change tiers or cancel? You can do both from your billing page.</p>`
    : `
    <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;">Add a card to keep your access</h1>
    <p style="margin:0 0 24px;font-size:15px;color:#4B5563;line-height:1.7;">Hey ${firstName}, your free trial ends ${dayLabel}. There's no payment method on your account yet, so access will pause when the trial runs out, your data and settings stay exactly where they are, they just go read-only until you pick a plan.${ai && ai.checks > 0 ? ' Your AI\'s 48-hour checks stop too.' : ''}</p>
    ${aiResultsBlock(ai)}
    ${ctaButton('Choose a plan &#8594;', billingUrl)}
    <p style="margin:24px 0 0;font-size:13px;color:#6B7280;text-align:center;">Plans start at $49/month. Cancel or switch any time.</p>`;

  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Trial ending',
      subject: hasPaymentMethod
        ? `Your eStore Factory trial ends ${dayLabel}`
        : `Action needed: your eStore Factory trial ends ${dayLabel}`,
      html:    sequenceBase('Trial Ending', body),
    });
    console.log(`[mail] trial-ending sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] trial-ending failed for ${email}:`, err);
    throw err;
  }
}

// ─── AI's first check (one-shot, to a seller on a trial) ─────────────────────

/**
 * Marketing-class: carries an unsubscribe link. Says only what that first check did, from its
 * own counts, so "nothing needed changing" is reported as the decision it was.
 */
export async function sendAiFirstCheckEmail(
  email: string,
  name: string,
  check: { seen: number; left_alone: number; adjusted: number; measuring: number },
  userId: string | number,
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const appBase = appUrl.replace(/\/dashboard\/?$/, '');
  const lines: string[] = [`looked at <b>${check.seen.toLocaleString('en-US')}</b> of your keywords`];
  if (check.left_alone > 0) lines.push(`found <b>${check.left_alone.toLocaleString('en-US')}</b> that needed no change and left them alone on purpose`);
  if (check.adjusted > 0) lines.push(`adjusted <b>${check.adjusted.toLocaleString('en-US')}</b> bid${check.adjusted === 1 ? '' : 's'}`);
  if (check.measuring > 0) lines.push(`is still measuring <b>${check.measuring.toLocaleString('en-US')}</b>`);
  const body = `
    <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;">Your AI just finished its first check</h1>
    <p style="margin:0 0 20px;font-size:15px;color:#4B5563;line-height:1.7;">Hey ${firstName}, your AI ${lines.join(', ')}.</p>
    <p style="margin:0 0 24px;font-size:15px;color:#4B5563;line-height:1.7;">It checks again every 48 hours. It waits for the result of each change before touching that keyword again, and every check is written up in your account, including the ones that change nothing.</p>
    ${ctaButton('See the check report &#8594;', `${appBase}/dashboard`)}`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'AI first check',
      subject: 'Your AI just finished its first check',
      html:    sequenceBase('AI First Check', body, unsubscribeUrl(userId)),
      listUnsubUrl: unsubscribeUrl(userId),
    });
    console.log(`[mail] ai-first-check sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] ai-first-check failed for ${email}:`, err);
    throw err;
  }
}

// ─── Data arrived (sent to user after first sync completes) ──────────────────

/**
 * "Your next step": set up AI Autopilot. Says only what Autopilot actually does. The link opens
 * the Autopilot page with its setup dialog (`?setup=1`); a signed-out seller is brought back
 * to it after signing in.
 */
function autopilotNextStep(): string {
  const appBase = appUrl.replace(/\/dashboard\/?$/, '');
  const setupUrl = `${appBase}/automation/autopilot?setup=1`;
  const point = (title: string, text: string) => `
      <tr><td style="padding:6px 0;vertical-align:top;width:22px;font-size:14px;color:#B3261E;">&#10003;</td>
          <td style="padding:6px 0;font-size:14px;color:#374151;line-height:1.6;"><b style="color:#1F2937;">${title}</b> ${text}</td></tr>`;
  return `
    <div style="background:#FEF2F2;border:1px solid #F8D3D0;border-radius:12px;padding:22px 22px 6px;margin:0 0 20px;">
      <div style="font-size:11px;font-weight:700;color:#B3261E;text-transform:uppercase;letter-spacing:1px;margin-bottom:8px;">Your next step</div>
      <div style="font-size:20px;font-weight:700;color:#1F2937;margin-bottom:8px;">Let AI Autopilot grow your profit</div>
      <p style="margin:0 0 12px;font-size:14px;color:#4B5563;line-height:1.7;">Your data is in, so the AI has everything it needs. Tell it your goal and it takes it from there:</p>
      <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:16px;">
        ${point('Smarter bids.', 'Checks every keyword every 48 hours and moves bids toward your target ACoS.')}
        ${point('Less wasted spend.', 'Blocks search terms that keep costing you without selling.')}
        ${point('New winners.', 'Finds search terms that already sell and turns them into keywords.')}
        ${point('No ads on empty shelves.', 'Pauses ads when a product is about to run out, and brings them back when it is restocked.')}
      </table>
      ${ctaButton('Set up Autopilot &#8594;', setupUrl)}
      <p style="margin:12px 0 16px;font-size:12px;color:#4B5563;text-align:center;">Takes about 2 minutes. You can choose to approve every change first.</p>
    </div>
    <p style="margin:0 0 24px;font-size:13px;color:#4B5563;text-align:center;">Or <a href="${appUrl}" style="color:#B3261E;font-weight:600;">view your dashboard</a> first.</p>`;
}

export async function sendDataArrivedEmail(
  email: string,
  name: string,
  metrics?: import('../workers/email-sequence.worker.js').DataArrivedMetrics | null,
  userId?: string | number,
  /**
   * True when this seller can switch Autopilot on and has not set it up yet. The email then
   * leads with that as the next step: Autopilot used to be a step in the onboarding wizard,
   * and is asked here instead, once there is data for it to work with.
   */
  offerAutopilot = false,
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;

  const fmt$ = (n: number) =>
    '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const fmtN = (n: number) =>
    n.toLocaleString('en-US');

  const hasData = metrics != null && (metrics.spend > 0 || metrics.sales > 0 || metrics.enabledCampaigns > 0);

  const metricsSection = hasData ? `
    <div style="font-size:11px;font-weight:700;color:#4B5563;text-transform:uppercase;letter-spacing:1px;margin-bottom:14px;">Last 30 Days at a Glance</div>
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;margin-bottom:8px;">
      <tr>
        <td style="padding:16px 10px;text-align:center;border-right:1px solid #E5E7EB;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Ad Spend</div>
          <div style="font-size:20px;font-weight:700;color:#1F2937;font-variant-numeric:tabular-nums;">${fmt$(metrics!.spend)}</div>
        </td>
        <td style="padding:16px 10px;text-align:center;border-right:1px solid #E5E7EB;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Attributed Sales</div>
          <div style="font-size:20px;font-weight:700;color:#1F2937;font-variant-numeric:tabular-nums;">${fmt$(metrics!.sales)}</div>
        </td>
        <td style="padding:16px 10px;text-align:center;border-right:1px solid #E5E7EB;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">ACoS</div>
          <div style="font-size:20px;font-weight:700;color:#1F2937;font-variant-numeric:tabular-nums;">${metrics!.acos.toFixed(1)}%</div>
        </td>
        <td style="padding:16px 10px;text-align:center;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">ROAS</div>
          <div style="font-size:20px;font-weight:700;color:#16A34A;font-variant-numeric:tabular-nums;">${metrics!.roas.toFixed(2)}x</div>
        </td>
      </tr>
    </table>
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;margin-bottom:28px;">
      <tr>
        <td style="padding:16px 10px;text-align:center;border-right:1px solid #E5E7EB;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Clicks</div>
          <div style="font-size:20px;font-weight:700;color:#1F2937;font-variant-numeric:tabular-nums;">${fmtN(metrics!.clicks)}</div>
        </td>
        <td style="padding:16px 10px;text-align:center;border-right:1px solid #E5E7EB;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Impressions</div>
          <div style="font-size:20px;font-weight:700;color:#1F2937;font-variant-numeric:tabular-nums;">${fmtN(metrics!.impressions)}</div>
        </td>
        <td style="padding:16px 10px;text-align:center;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Active Campaigns</div>
          <div style="font-size:20px;font-weight:700;color:#B3261E;font-variant-numeric:tabular-nums;">${fmtN(metrics!.enabledCampaigns)}</div>
        </td>
      </tr>
    </table>` : `
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:32px;">
      <tr><td style="padding:12px 0;border-bottom:1px solid #F5F5F5;">
        <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Campaign analytics</div>
        <div style="font-size:13px;color:#4B5563;line-height:1.5;">See impressions, clicks, spend, and ROAS across all your campaigns in one view.</div>
      </td></tr>
      <tr><td style="padding:12px 0;border-bottom:1px solid #F5F5F5;">
        <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Bid automation</div>
        <div style="font-size:13px;color:#4B5563;line-height:1.5;">Create rules to auto-adjust bids based on ACOS, conversion rate, or day-of-week performance.</div>
      </td></tr>
      <tr><td style="padding:12px 0;">
        <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Sales reporting</div>
        <div style="font-size:13px;color:#4B5563;line-height:1.5;">Track organic vs. paid sales, orders, and revenue by marketplace from a single dashboard.</div>
      </td></tr>
    </table>`;

  const body = `
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding-bottom:24px;">
      <table cellpadding="0" cellspacing="0"><tr><td style="width:60px;height:60px;background-color:#DCFCE7;border-radius:50%;text-align:center;vertical-align:middle;">
        <span style="font-size:28px;line-height:60px;color:#15803D;">&#10003;</span>
      </td></tr></table>
    </td></tr></table>
    <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#1F2937;text-align:center;">Your data has arrived, ${firstName}!</h1>
    <p style="margin:0 0 28px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">Congratulations, your Amazon Seller and Advertising data has synced successfully. Your dashboard is now live with real performance data.</p>
    <hr style="border:none;border-top:1px solid #E5E7EB;margin:0 0 24px;">
    ${metricsSection}
    ${offerAutopilot ? autopilotNextStep() : ctaButton('View Your Dashboard &#8594;', appUrl)}
    ${demoBlock()}`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Data arrived',
      subject:      `Your Amazon data is ready - ${firstName}, your dashboard is live!`,
      html:         sequenceBase('Your Data Has Arrived', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] data-arrived sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] data-arrived failed for ${email}:`, err);
    throw err;
  }
}

// ─── First analysis failed: fetch completed but core data didn't come through ──
// Sent when a new user's first fetch settles but the core dashboard reports failed
// (typically a bad / revoked Amazon connection). Prompts them to reconnect.

export async function sendReconnectRequiredEmail(email: string, name: string, userId?: string | number): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const connectUrl = appUrl.replace('/dashboard', '/onboarding-user');
  const body = `
    <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#1F2937;text-align:center;">${firstName}, we couldn't pull your Amazon data</h1>
    <p style="margin:0 0 28px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">We tried to sync your first analysis, but Amazon rejected the connection, this usually means the authorization expired or was revoked. Reconnect your account and we'll pull your data right away.</p>
    <hr style="border:none;border-top:1px solid #E5E7EB;margin:0 0 24px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:28px;">
      <tr><td style="padding:20px 24px;">
        <div style="font-size:13px;font-weight:700;color:#1F2937;margin-bottom:8px;">Reconnect to continue:</div>
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:8px 0;border-bottom:1px solid #F5F5F5;font-size:13px;color:#4B5563;line-height:1.5;">
            <strong style="color:#1F2937;">1. Amazon Seller Central</strong>, for sales, orders, and inventory data
          </td></tr>
          <tr><td style="padding:8px 0;font-size:13px;color:#4B5563;line-height:1.5;">
            <strong style="color:#1F2937;">2. Amazon Advertising API</strong>, for campaign metrics and bid automation
          </td></tr>
        </table>
      </td></tr>
    </table>
    ${ctaButton('Reconnect Amazon Accounts &#8594;', connectUrl)}
    ${demoBlock()}`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Reconnect required',
      subject:      `${firstName}, reconnect your Amazon account`,
      html:         sequenceBase('Reconnect Your Amazon Account', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] reconnect-required sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] reconnect-required failed for ${email}:`, err);
    throw err;
  }
}

// ─── Weekly performance email ─────────────────────────────────────────────────

type WeeklyMetrics = { spend: number; sales: number; impressions: number; clicks: number } | null;

function fmtCurrency(n: number): string {
  return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}
function fmtNumber(n: number): string {
  return n.toLocaleString('en-US');
}

function metricCard(label: string, value: string, valueColor = '#1F2937'): string {
  return `<td style="padding:4px;width:33.33%;">
    <table width="100%" cellpadding="0" cellspacing="0">
      <tr><td style="padding:14px 10px;background-color:#F9FAFB;border:1px solid #E5E7EB;border-radius:8px;text-align:center;">
        <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:8px;">${label}</div>
        <div style="font-size:20px;font-weight:700;color:${valueColor};">${value}</div>
      </td></tr>
    </table>
  </td>`;
}

export async function sendWeeklyPerformanceEmail(
  email: string,
  name: string,
  metrics: WeeklyMetrics,
  userId?: string | number,
): Promise<void> {
  const firstName  = name.split(' ')[0] ?? name;
  const now        = new Date();
  const start      = new Date(now); start.setDate(now.getDate() - 7);
  const range      = `${start.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} – ${now.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}`;
  const bookCallUrl = appUrl.replace('/dashboard', '/book-a-call');

  let metricsSection: string;
  if (metrics) {
    const acos = metrics.spend > 0 && metrics.sales > 0
      ? ((metrics.spend / metrics.sales) * 100).toFixed(2) + '%'
      : '-';
    const roas = metrics.spend > 0
      ? (metrics.sales / metrics.spend).toFixed(2) + 'x'
      : '-';
    const cpc  = metrics.clicks > 0
      ? fmtCurrency(metrics.spend / metrics.clicks)
      : '-';

    metricsSection = `
    <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;border-radius:10px;padding:16px;margin-bottom:28px;">
      <tr><td>
        <div style="font-size:11px;font-weight:700;color:#4B5563;text-transform:uppercase;letter-spacing:1px;margin-bottom:12px;">Advertising Performance</div>
        <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:8px;">
          <tr>
            ${metricCard('Attributed Sales', fmtCurrency(metrics.sales), '#12B76A')}
            ${metricCard('Ad Spend', fmtCurrency(metrics.spend))}
            ${metricCard('ACOS', acos)}
          </tr>
        </table>
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr>
            ${metricCard('ROAS (14 Day)', roas)}
            ${metricCard('CPC', cpc)}
            ${metricCard('Clicks', fmtNumber(metrics.clicks))}
          </tr>
        </table>
      </td></tr>
    </table>`;
  } else {
    metricsSection = `
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:28px;background-color:#F9FAFB;">
      <tr><td style="padding:20px 24px;text-align:center;">
        <p style="margin:0;font-size:14px;color:#4B5563;line-height:1.6;">No campaign data available for this week yet.<br>Your metrics will appear here once your reports have synced.</p>
      </td></tr>
    </table>`;
  }

  const body = `
    <h1 style="margin:0 0 4px;font-size:22px;font-weight:700;color:#1F2937;">Weekly Performance Report</h1>
    <p style="margin:0 0 20px;font-size:13px;color:#6B7280;">${range}</p>
    <p style="margin:0 0 24px;font-size:15px;color:#4B5563;line-height:1.7;">Hi ${firstName}, here&#8217;s a snapshot of your Amazon advertising performance over the past 7 days.</p>
    ${metricsSection}
    ${ctaButton('View Full Dashboard &#8594;', appUrl)}
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #F8D3D0;border-radius:8px;background-color:#FEF2F2;margin-top:24px;">
      <tr><td style="padding:18px 24px;">
        <div style="font-size:13px;font-weight:700;color:#B3261E;margin-bottom:6px;">Want to improve these numbers?</div>
        <p style="margin:0 0 14px;font-size:13px;color:#4B5563;line-height:1.6;">Our team is available for a 30-minute call to walk through your campaigns, reduce wasted spend, and improve your ROAS.</p>
        <a href="${bookCallUrl}" style="display:inline-block;background-color:#B3261E;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:700;padding:10px 28px;border-radius:6px;">Book a 30-Min Support Call &#8594;</a>
      </td></tr>
    </table>`;

  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   WEEKLY_PERFORMANCE_EMAIL_NAME,
      subject:      `Your weekly Amazon advertising report - ${range}`,
      html:         sequenceBase('Weekly Performance Report', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] weekly-performance sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] weekly-performance failed for ${email}:`, err);
    throw err;
  }
}

// ─── Weekly report email (PDF attachment) ────────────────────────────────────

export async function sendWeeklyReportEmail(
  email: string,
  name: string,
  pdfBuffer: Buffer,
  analysis: import('./weekly-report-pdf.service.js').WeeklyAnalysis,
  userId?: string | number,
  brandName?: string | null,
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;

  const sym  = analysis.currencySymbol ?? '$';
  const fmt$ = (n: number) => sym + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  const salesLine = analysis.salesDirection === 'up'
    ? `<strong>Sales increased by ${Math.abs(analysis.salesChange).toFixed(1)}%</strong> compared to last week, great momentum!`
    : analysis.salesDirection === 'down'
      ? `<strong>Sales declined by ${Math.abs(analysis.salesChange).toFixed(1)}%</strong> compared to last week, review the action plan below.`
      : `<strong>Sales were flat</strong> compared to last week.`;

  const acosLine = analysis.acosDirection === 'improved'
    ? `<strong>ACoS improved</strong> by ${Math.abs(analysis.acosChange).toFixed(2)}%, your ad spend is becoming more efficient.`
    : analysis.acosDirection === 'worsened'
      ? `<strong>ACoS worsened</strong> by ${Math.abs(analysis.acosChange).toFixed(2)}%, ad spend efficiency needs attention.`
      : `<strong>ACoS stayed consistent</strong> week over week.`;

  const roasLine = analysis.roas > 0
    ? `<strong>ROAS is ${analysis.roas.toFixed(2)}x</strong>, you're earning ${analysis.roas.toFixed(2)}x back for every ${sym}1 spent on ads.`
    : '';

  const acosColor = analysis.acosDirection === 'improved' ? '#16A34A' : analysis.acosDirection === 'worsened' ? '#DC2626' : '#1F2937';

  const stepsHtml = analysis.nextSteps
    .map(s => `<li style="margin-bottom:8px;color:#374151;font-size:14px;line-height:1.6;">${s}</li>`)
    .join('');

  const metricsRow = `
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;margin-bottom:24px;">
      <tr>
        <td style="padding:18px 10px;text-align:center;border-right:1px solid #E5E7EB;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">Attributed Sales</div>
          <div style="font-size:20px;font-weight:700;color:#1F2937;font-variant-numeric:tabular-nums;">${fmt$(analysis.attributedSales)}</div>
        </td>
        <td style="padding:18px 10px;text-align:center;border-right:1px solid #E5E7EB;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">Ad Cost</div>
          <div style="font-size:20px;font-weight:700;color:#1F2937;font-variant-numeric:tabular-nums;">${fmt$(analysis.cost)}</div>
        </td>
        <td style="padding:18px 10px;text-align:center;border-right:1px solid #E5E7EB;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">ACoS</div>
          <div style="font-size:20px;font-weight:700;color:${acosColor};font-variant-numeric:tabular-nums;">${analysis.acos.toFixed(1)}%</div>
        </td>
        <td style="padding:18px 10px;text-align:center;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">ROAS</div>
          <div style="font-size:20px;font-weight:700;color:#16A34A;font-variant-numeric:tabular-nums;">${analysis.roas.toFixed(2)}x</div>
        </td>
      </tr>
    </table>`;

  const body = `
    <h1 style="margin:0 0 4px;font-size:22px;font-weight:700;color:#1F2937;">Weekly Performance Summary</h1>
    <p style="margin:0 0 4px;font-size:13px;color:#6B7280;">${analysis.dateRange}</p>
    <p style="margin:0 0 20px;font-size:13px;">
      ${brandName ? `<span style="color:#B3261E;font-weight:700;">${brandName}</span><span style="color:#9CA3AF;"> · </span>` : ''}
      <span style="color:#B3261E;font-weight:700;">${analysis.salesChannel}</span>
      <span style="color:#9CA3AF;"> · </span>
      <span style="color:#4B5563;">${analysis.marketplaceName}</span>
      <span style="color:#9CA3AF;"> · </span>
      <span style="color:#4B5563;">${name}</span>
    </p>
    <p style="margin:0 0 20px;font-size:15px;color:#4B5563;line-height:1.7;">Hi ${firstName}, your weekly Amazon performance report${brandName ? ` for <strong>${brandName}</strong>` : ''} on <strong>${analysis.salesChannel}</strong> is attached. Here's a quick snapshot:</p>

    ${metricsRow}

    <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;border-radius:10px;padding:20px;margin-bottom:24px;">
      <tr><td>
        <div style="font-size:11px;font-weight:700;color:#4B5563;text-transform:uppercase;letter-spacing:1px;margin-bottom:14px;">This Week At a Glance</div>
        <p style="margin:0 0 10px;font-size:14px;color:#1F2937;line-height:1.7;">${salesLine}</p>
        <p style="margin:0 0 10px;font-size:14px;color:#1F2937;line-height:1.7;">${acosLine}</p>
        ${roasLine ? `<p style="margin:0;font-size:14px;color:#1F2937;line-height:1.7;">${roasLine}</p>` : ''}
      </td></tr>
    </table>

    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:24px;">
      <tr><td style="padding:18px 24px;">
        <div style="font-size:11px;font-weight:700;color:#4B5563;text-transform:uppercase;letter-spacing:1px;margin-bottom:12px;">Recommended Next Steps</div>
        <ul style="margin:0;padding-left:20px;">
          ${stepsHtml}
        </ul>
      </td></tr>
    </table>

    <p style="margin:0 0 20px;font-size:13px;color:#4B5563;"><strong>Full report is attached</strong>, open the PDF for detailed weekly tables, campaign type breakdown, and keyword match type analysis.</p>

    ${ctaButton('View Dashboard &#8594;', appUrl)}`;

  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   WEEKLY_REPORT_EMAIL_NAME,
      archiveLabel: analysis.salesChannel ? `${analysis.salesChannel} weekly report` : undefined,
      subject:      `${brandName ? brandName + ', ' : ''}${analysis.salesChannel} weekly report - ${analysis.dateRange}`,
      html:         sequenceBase('Weekly Performance Report', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
      attachments: [
        {
          filename:    `weekly-report-${new Date().toISOString().slice(0, 10)}.pdf`,
          content:     pdfBuffer,
          contentType: 'application/pdf',
        },
      ],
    });
    console.log(`[mail] weekly-report sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] weekly-report failed for ${email}:`, err);
    throw err;
  }
}

// ─── Recommendation alert notification ────────────────────────────────────────

export type AlertChange = {
  alertType: string;
  label: string;
  previousCount: number;
  currentCount: number;
};

export const ALERT_LABELS: Record<string, string> = {
  out_of_stock:                    'Out of Stock',
  incomplete_products:             'Incomplete Products',
  inactive_products:               'Inactive Products',
  non_advertised:                  'Non-Advertised Products',
  buyBox_affected_products:        'BuyBox Affected Products',
  diff_sku_of_same_asin:           'Different SKUs of Same ASIN',
  ineligible_ads:                  'Ineligible Ads',
  campaigns_rejected:              'Campaigns Getting Rejected',
  payment_billing_notifications:   'Payment / CC Issue in Advertised Account',
  acos_increasing_by_higher_margin:'ACoS Increasing by Higher Margin',
  negative_product_review:         'Getting Negative Product Reviews',
  negative_seller_feedbacks:       'Negative Seller Feedbacks',
  adv_performance_reduced:         'Advertising Performance Reduced',
  product_issue_duration:          'Product Issue Duration',
  sales_price_changes:             'Sales Price Changes',
};

function alertChangesHtml(changes: AlertChange[]): string {
  const rows = changes.map((c) => {
    const isNew  = c.previousCount === 0;
    const badge  = isNew
      ? `<span style="background-color:#FDE7E5;color:#B3261E;font-size:10px;font-weight:700;padding:2px 8px;border-radius:10px;text-transform:uppercase;letter-spacing:0.6px;margin-left:8px;">New</span>`
      : '';
    const change = isNew
      ? `<span style="color:#DC2626;font-weight:700;">${c.currentCount}</span>`
      : `<span style="color:#4B5563;">${c.previousCount}</span> &rarr; <span style="color:#DC2626;font-weight:700;">${c.currentCount}</span>`;

    return `<tr>
      <td style="padding:12px 16px;border-bottom:1px solid #F5F5F5;font-size:14px;color:#1F2937;font-weight:500;">
        ${c.label}${badge}
      </td>
      <td style="padding:12px 16px;border-bottom:1px solid #F5F5F5;font-size:14px;text-align:right;font-variant-numeric:tabular-nums;">
        ${change}
      </td>
    </tr>`;
  }).join('');

  return `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;overflow:hidden;margin-bottom:28px;">
    <thead>
      <tr style="background-color:#F9FAFB;">
        <th style="padding:10px 16px;font-size:11px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;text-align:left;">Alert Type</th>
        <th style="padding:10px 16px;font-size:11px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;text-align:right;">Count</th>
      </tr>
    </thead>
    <tbody>${rows}</tbody>
  </table>`;
}

export async function sendRecommendationAlertEmail(
  email: string,
  name: string,
  changes: AlertChange[],
  userId?: string | number,
): Promise<void> {
  if (!changes.length) return;
  const firstName   = name.split(' ')[0] ?? name;
  const alertsUrl   = appUrl.replace('/dashboard', '/recommendation-alerts');
  const newCount    = changes.filter((c) => c.previousCount === 0).length;
  const updCount    = changes.length - newCount;
  const subjectParts: string[] = [];
  if (newCount)  subjectParts.push(`${newCount} new alert type${newCount > 1 ? 's' : ''}`);
  if (updCount)  subjectParts.push(`${updCount} alert${updCount > 1 ? 's' : ''} increased`);

  const body = `
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding-bottom:18px;">
      <table cellpadding="0" cellspacing="0">
        <tr><td style="background-color:#FEF2F2;color:#DC2626;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
          Recommendation Alerts
        </td></tr>
      </table>
    </td></tr></table>
    <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1F2937;">New alerts detected, ${firstName}</h1>
    <p style="margin:0 0 24px;font-size:14px;color:#4B5563;line-height:1.7;">
      The following recommendation alerts have new or increased counts in your account. Review them and take action to improve your Amazon performance.
    </p>
    ${alertChangesHtml(changes)}
    ${ctaButton('View Recommendation Alerts &#8594;', alertsUrl)}
    <p style="margin:20px 0 0;font-size:13px;color:#6B7280;text-align:center;">
      You will only receive this email when alert counts increase, not for the same numbers again.
    </p>`;

  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Recommendation alert',
      subject:      `${subjectParts.join(' & ')} in your account`,
      html:         sequenceBase('eStore Factory Recommendation Alerts', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] recommendation-alert sent to ${email} changes=${changes.length} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] recommendation-alert failed for ${email}:`, err);
  }
}

// ─── Alert email ──────────────────────────────────────────────────────────────

export async function sendAlertEmail(
  email: string,
  name: string,
  alertType: string,
  alertMessage: string,
  userId?: string | number,
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const escapedMsg = alertMessage.replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const body = `
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td style="padding-bottom:20px;">
      <table cellpadding="0" cellspacing="0">
        <tr><td style="background-color:#FEF2F2;color:#DC2626;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
          ${alertType.replace(/</g, '&lt;').replace(/>/g, '&gt;')}
        </td></tr>
      </table>
    </td></tr></table>
    <h1 style="margin:0 0 16px;font-size:22px;font-weight:700;color:#1F2937;">Heads up, ${firstName}</h1>
    <p style="margin:0 0 28px;font-size:15px;color:#4B5563;line-height:1.7;white-space:pre-wrap;">${escapedMsg}</p>
    ${ctaButton('View Dashboard &#8594;', appUrl)}
    <p style="margin:24px 0 0;font-size:13px;color:#6B7280;text-align:center;">
      Need help? <a href="${demoCalUrl}" style="color:#B3261E;text-decoration:none;">Book a call with our team</a>
    </p>`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Alert',
      subject:      `${alertType}, review needed in your account`,
      html:         sequenceBase('eStore Factory Alert', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] alert sent to ${email} type="${alertType}" - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] alert failed for ${email}:`, err);
    throw err;
  }
}

// ─── Autopilot notice (safety check, monthly budget) ─────────────────────────

/**
 * Something Autopilot did by itself that the seller should hear about: the spend safety check
 * started or ended, or the monthly budget ran out. Plain sentences in, escaped here.
 */
export async function sendAutopilotNoticeEmail(
  email: string,
  name: string,
  notice: { logAs: string; subject: string; heading: string; paragraphs: string[] },
  userId: string | number,
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const paras = notice.paragraphs
    .map((p) => `<p style="margin:0 0 16px;font-size:15px;color:#4B5563;line-height:1.7;">${escapeHtml(p)}</p>`)
    .join('');
  const body = `
    <h1 style="margin:0 0 16px;font-size:22px;font-weight:700;color:#1F2937;">${escapeHtml(notice.heading)}</h1>
    <p style="margin:0 0 16px;font-size:15px;color:#4B5563;line-height:1.7;">Hi ${escapeHtml(firstName)},</p>
    ${paras}
    <div style="height:12px;"></div>
    ${ctaButton('Open Autopilot &#8594;', `${appBaseUrl()}/automation/autopilot`)}`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   notice.logAs,
      subject: notice.subject,
      html:    sequenceBase(notice.heading, body, unsubscribeUrl(userId)),
      listUnsubUrl: unsubscribeUrl(userId),
    });
    console.log(`[mail] autopilot-notice "${notice.logAs}" sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] autopilot-notice failed for ${email}:`, err);
    throw err;
  }
}

// ─── OTP reminder (sent to unverified users 24 h after signup) ───────────────
// Not sent while AUTH_EMAILS_HANDLED_BY_ESF: sign-up and verification are on eStore Factory.

export async function sendOtpReminderEmail(email: string, name: string, userId?: string | number): Promise<void> {
  if (AUTH_EMAILS_HANDLED_BY_ESF) {
    logAuthEmailSkipped('otp-reminder', email);
    return;
  }
  const firstName  = name.split(' ')[0] ?? name;
  const signupUrl  = appUrl.replace('/dashboard', '/auth/sign-in');
  const body = `
    <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#1F2937;text-align:center;">Almost there, ${firstName}!</h1>
    <p style="margin:0 0 28px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">You started signing up for eStore Factory but your email hasn&#8217;t been verified yet. Your account is ready, just complete verification to unlock your dashboard.</p>
    <hr style="border:none;border-top:1px solid #E5E7EB;margin:0 0 28px;">
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:28px;">
      <tr><td style="padding:20px 24px;">
        <div style="font-size:13px;font-weight:700;color:#1F2937;margin-bottom:10px;">To complete your signup:</div>
        <table width="100%" cellpadding="0" cellspacing="0">
          <tr><td style="padding:8px 0;border-bottom:1px solid #F5F5F5;font-size:13px;color:#4B5563;line-height:1.5;">
            <strong style="color:#1F2937;">1.</strong> Go to the eStore Factory sign-in page
          </td></tr>
          <tr><td style="padding:8px 0;border-bottom:1px solid #F5F5F5;font-size:13px;color:#4B5563;line-height:1.5;">
            <strong style="color:#1F2937;">2.</strong> Enter your email to receive a fresh verification code
          </td></tr>
          <tr><td style="padding:8px 0;font-size:13px;color:#4B5563;line-height:1.5;">
            <strong style="color:#1F2937;">3.</strong> Enter the code and you&#8217;re in
          </td></tr>
        </table>
      </td></tr>
    </table>
    ${ctaButton('Verify My Email &#8594;', signupUrl)}
    ${demoBlock()}`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'OTP reminder',
      subject:      `${firstName}, complete your eStore Factory signup`,
      html:         sequenceBase('Complete Your eStore Factory Signup', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] otp-reminder sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] otp-reminder failed for ${email}:`, err);
    throw err;
  }
}

// ─── New-user notification (sent to NOTIFY_EMAILS list) ──────────────────────

/**
 * Tells the team that an account's Amazon access has been revoked.
 *
 * Worth its own alert rather than a line in the daily digest: a revoked grant stops every
 * sync, rule and report for that seller immediately, and until someone re-authorises it
 * the account is dead. The seller is emailed too, but they may not read it, and the first
 * they otherwise hear of it is a raw Amazon error on a page.
 */
export async function sendAccessRevokedNotification(
  name: string,
  email: string,
  credentialType: string,
  marketplaceId: string,
): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  const subject = `Amazon access revoked - ${name || email}`;
  const html = adminShell({
    title:      'Amazon Access Revoked',
    badge:      'Access revoked',
    badgeBg:    '#FEE2E2',
    badgeColor: '#991B1B',
    heading:    `${escHtml(name || '(no name)')} &lt;${escHtml(email)}&gt;`,
    intro:      `Amazon refused the refresh token for <strong>${escHtml(credentialType)}</strong> on marketplace <strong>${escHtml(marketplaceId)}</strong> (<code>invalid_grant</code>).`,
    body:       `<p style="margin:0;font-size:14px;color:#4B5563;line-height:1.6;">Everything for this account has stopped, syncs, rules, reports, until they re-authorise. They have been emailed asking them to reconnect.</p>`,
  });
  try {
    const info = await send({
      from: fromAddress(),
      to: NOTIFY_EMAILS,
      subject,
      html,
    });
    console.log(`[mail] access-revoked notice sent for ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] access-revoked notice failed for ${email}:`, err);
  }
}

export async function sendNewUserNotification(name: string, email: string, phone?: string): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  if (!SIGNUP_CONNECT_NOTIFY_ENABLED) {
    // See the comment on SIGNUP_CONNECT_NOTIFY_ENABLED — the signup still happens
    // and still shows up in the daily ops digest; only this instant alert is off.
    console.log(
      `[mail] New-user notification PAUSED by NOTIFY_SIGNUP_CONNECT=off, ` +
      `${name} <${email}> signed up`,
    );
    return;
  }
  const joinedAt = new Date().toLocaleString('en-IN', {
    timeZone:  'Asia/Kolkata',
    dateStyle: 'long',
    timeStyle: 'short',
  }) + ' IST';
  const phoneText = phone && phone.trim() ? phone.trim() : 'Not provided';
  try {
    const info = await send({
      from:    fromAddress(),
      to:      NOTIFY_EMAILS,
      subject: `New user joined eStore Factory - ${name} (${email})`,
      html:    notifyEmailHtml(name, email, phoneText, joinedAt),
    });
    console.log(`[mail] New-user notification sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send new-user notification:`, err);
    throw err;
  }
}

// ─── Subscription-cancelled notification (sent to NOTIFY_EMAILS list) ────────

/** Escape values interpolated into the cancellation template — `reason` arrives over HTTP. */
export interface SubscriptionCancellationNotice {
  name: string;
  email: string;
  userId: string | number;
  /** Package being cancelled, e.g. "Growth" — or "Trial" when it was never billed. */
  plan: string;
  /** Reason picked in the cancel modal; the API allows omitting it. */
  reason?: string | null;
  /** True when the subscription was still in its trial — i.e. never paid a cent. */
  wasTrialing: boolean;
  /** False when access continues until the paid period ends. */
  immediate: boolean;
  /** Human-readable date access stops, or null when it stopped immediately. */
  accessEndsAt: string | null;
  /** Formatted recurring price, e.g. "USD 79.00 / month". Null for a trial, which was never billed. */
  price: string | null;
}

export async function sendSubscriptionCancelledNotification(
  notice: SubscriptionCancellationNotice,
): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  const cancelledAt = new Date().toLocaleString('en-IN', {
    timeZone:  'Asia/Kolkata',
    dateStyle: 'long',
    timeStyle: 'short',
  }) + ' IST';
  const reason = notice.reason?.trim() || 'Not provided';
  try {
    const info = await send({
      from:    fromAddress(),
      to:      NOTIFY_EMAILS,
      subject: `Subscription cancelled - ${notice.name} (${notice.email}) - ${reason}`,
      html:    cancellationEmailHtml(notice, reason, cancelledAt),
    });
    console.log(`[mail] Cancellation notification sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send cancellation notification:`, err);
    throw err;
  }
}

function cancellationEmailHtml(
  notice: SubscriptionCancellationNotice,
  reason: string,
  cancelledAt: string,
): string {
  const stage = notice.wasTrialing ? 'Trial &mdash; never billed' : 'Paying customer';
  const timing = notice.immediate
    ? 'Immediately &mdash; access already revoked'
    : `At period end${notice.accessEndsAt ? ` &mdash; ${escHtml(notice.accessEndsAt)}` : ''}`;

  // Zebra-striped rows, matching the other admin notifications in this file.
  const rows: Array<[string, string]> = [
    ['Name',            escHtml(notice.name)],
    ['Email',           `<a href="mailto:${escHtml(notice.email)}" style="font-size:16px;color:#B3261E;text-decoration:none;">${escHtml(notice.email)}</a>`],
    ['User ID',         escHtml(String(notice.userId))],
    ['Plan',            notice.price
      ? `${escHtml(notice.plan)} &mdash; ${escHtml(notice.price)}`
      : escHtml(notice.plan)],
    ['Stage',           stage],
    ['Access ends',     timing],
    ['Cancelled at',    escHtml(cancelledAt)],
  ];

  const rowHtml = rows
    .map(
      ([label, value], i, all) => `
              <tr>
                <td style="padding:18px 24px;${i === all.length - 1 ? '' : 'border-bottom:1px solid #E5E7EB;'}background-color:${i % 2 === 0 ? '#F9FAFB' : '#FFFFFF'};">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">${label}</div>
                  <div style="font-size:16px;font-weight:600;color:#1F2937;">${value}</div>
                </td>
              </tr>`,
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Subscription Cancelled, eStore Factory</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F5F5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

        <!-- Header -->
        <tr>
          <td style="${HEADER_CELL}padding:22px 40px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="vertical-align:middle;">${esfLogoImg()}</td>
                <td align="right" style="font-size:11px;color:#4B5563;text-transform:uppercase;letter-spacing:0.8px;vertical-align:middle;">Admin Notification</td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="background-color:#FFFFFF;padding:40px;border-radius:0 0 12px 12px;">

            <!-- Badge -->
            <table cellpadding="0" cellspacing="0" style="margin-bottom:22px;">
              <tr><td style="background-color:#FEE2E2;color:#991B1B;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
                &#8722; Subscription Cancelled
              </td></tr>
            </table>

            <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1F2937;">A subscription was cancelled</h1>
            <p style="margin:0 0 28px;font-size:14px;color:#4B5563;line-height:1.6;">The reason below is what the customer selected in the cancellation dialog.</p>

            <!-- Reason (the point of this email) -->
            <table width="100%" cellpadding="0" cellspacing="0" style="border-left:4px solid #B3261E;background-color:#FEF2F2;border-radius:6px;margin-bottom:28px;">
              <tr>
                <td style="padding:18px 24px;">
                  <div style="font-size:10px;font-weight:700;color:#B3261E;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">Reason for cancelling</div>
                  <div style="font-size:17px;font-weight:700;color:#1F2937;line-height:1.5;">${escHtml(reason)}</div>
                </td>
              </tr>
            </table>

            <!-- Info card -->
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:32px;overflow:hidden;">${rowHtml}
            </table>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#6B7280;">Automated notification from the eStore Factory admin system.</p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ─── Subscription paused (team notification) ─────────────────────────────────

export interface SubscriptionPauseNotice {
  name: string;
  email: string;
  userId: string | number;
  plan: string;
  durationDays: number;
  /** Unix seconds billing resumes automatically. */
  resumesAt: number;
  /** Cancel reason the customer had picked before choosing to pause instead. */
  reason?: string | null;
  /** 1-based count of pauses in the last 365 days, including this one. */
  pauseNumber: number;
}

/** A customer chose a pause over cancelling — a save, but one worth following up. */
export async function sendSubscriptionPausedNotification(notice: SubscriptionPauseNotice): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  const fmt = (d: Date) => d.toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'long' });
  const reason = notice.reason?.trim() || 'Not provided';

  const rows: Array<[string, string]> = [
    ['Name',            escHtml(notice.name)],
    ['Email',           `<a href="mailto:${escHtml(notice.email)}" style="font-size:16px;color:#B3261E;text-decoration:none;">${escHtml(notice.email)}</a>`],
    ['User ID',         escHtml(String(notice.userId))],
    ['Plan',            escHtml(notice.plan)],
    ['Paused for',      `${notice.durationDays} days`],
    ['Billing resumes', escHtml(fmt(new Date(notice.resumesAt * 1000)))],
    ['Pauses this year', `${notice.pauseNumber} of 3`],
  ];
  const rowHtml = rows
    .map(
      ([label, value], i, all) => `
              <tr>
                <td style="padding:18px 24px;${i === all.length - 1 ? '' : 'border-bottom:1px solid #E5E7EB;'}background-color:${i % 2 === 0 ? '#F9FAFB' : '#FFFFFF'};">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">${label}</div>
                  <div style="font-size:16px;font-weight:600;color:#1F2937;">${value}</div>
                </td>
              </tr>`,
    )
    .join('');

  const html = `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Subscription Paused, eStore Factory</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F5F5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <tr>
          <td style="${HEADER_CELL}padding:22px 40px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="vertical-align:middle;">${esfLogoImg()}</td>
                <td align="right" style="font-size:11px;color:#4B5563;text-transform:uppercase;letter-spacing:0.8px;vertical-align:middle;">Admin Notification</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="background-color:#FFFFFF;padding:40px;border-radius:0 0 12px 12px;">
            <table cellpadding="0" cellspacing="0" style="margin-bottom:22px;">
              <tr><td style="background-color:#FDE7E5;color:#B3261E;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
                Subscription Paused
              </td></tr>
            </table>
            <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1F2937;">A customer paused instead of cancelling</h1>
            <p style="margin:0 0 28px;font-size:14px;color:#4B5563;line-height:1.6;">Billing and automations are paused; reports keep syncing. Billing resumes on its own on the date below.</p>
            <table width="100%" cellpadding="0" cellspacing="0" style="border-left:4px solid #B3261E;background-color:#FEF2F2;border-radius:6px;margin-bottom:28px;">
              <tr>
                <td style="padding:18px 24px;">
                  <div style="font-size:10px;font-weight:700;color:#B3261E;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">Reason they were cancelling</div>
                  <div style="font-size:17px;font-weight:700;color:#1F2937;line-height:1.5;">${escHtml(reason)}</div>
                </td>
              </tr>
            </table>
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:32px;overflow:hidden;">${rowHtml}
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#6B7280;">Automated notification from the eStore Factory admin system.</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

  const info = await send({
    from:    fromAddress(),
    to:      NOTIFY_EMAILS,
    subject: `Subscription paused ${notice.durationDays} days - ${notice.name} (${notice.email}) - ${reason}`,
    html,
  });
  console.log(`[mail] Pause notification sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
}

// ─── Next-step admin notification ────────────────────────────────────────────

export async function sendNextStepAdminNotification(
  adminEmail: string,
  userName: string,
  userEmail: string,
  note: string,
): Promise<void> {
  try {
    await send({
      from:    fromAddress(),
      to:      adminEmail,
      subject: `User email sent - ${userName}`,
      text:    `${userName} (${userEmail}): ${note}`,
    });
  } catch (err) {
    console.error(`[mail] sendNextStepAdminNotification failed for ${adminEmail}:`, err);
  }
}

// ─── Admin-notification shell ────────────────────────────────────────────────
//
// The three team-facing templates above (new user, cancellation, next step) each
// carry their own copy of this markup. New templates share it instead; the older
// ones are deliberately left alone rather than re-flowed in the same change.

function adminShell(opts: {
  title: string;
  badge: string;
  badgeBg: string;
  badgeColor: string;
  heading: string;
  intro: string;
  body: string;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>${opts.title}</title>
</head>
<body style="margin:0;padding:0;background-color:#F5F5F5;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F5F5F5;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:680px;width:100%;">

        <tr>
          <td style="${HEADER_CELL}padding:22px 40px;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="vertical-align:middle;">${esfLogoImg()}</td>
                <td align="right" style="font-size:11px;color:#4B5563;text-transform:uppercase;letter-spacing:0.8px;vertical-align:middle;">Admin Notification</td>
              </tr>
            </table>
          </td>
        </tr>

        <tr>
          <td style="background-color:#FFFFFF;padding:40px;border-radius:0 0 12px 12px;">

            <table cellpadding="0" cellspacing="0" style="margin-bottom:22px;">
              <tr><td style="background-color:${opts.badgeBg};color:${opts.badgeColor};font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
                ${opts.badge}
              </td></tr>
            </table>

            <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#1F2937;">${opts.heading}</h1>
            <p style="margin:0 0 28px;font-size:14px;color:#4B5563;line-height:1.6;">${opts.intro}</p>

            ${opts.body}

          </td>
        </tr>

        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#6B7280;">Automated notification from the eStore Factory admin system.</p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

/** Zebra-striped label/value card — the shape used by every admin notification. */
function adminInfoCard(rows: Array<[string, string]>): string {
  const rowHtml = rows
    .map(
      ([label, value], i, all) => `
              <tr>
                <td style="padding:16px 24px;${i === all.length - 1 ? '' : 'border-bottom:1px solid #E5E7EB;'}background-color:${i % 2 === 0 ? '#F9FAFB' : '#FFFFFF'};">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">${label}</div>
                  <div style="font-size:16px;font-weight:600;color:#1F2937;">${value}</div>
                </td>
              </tr>`,
    )
    .join('');
  return `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:28px;overflow:hidden;">${rowHtml}
            </table>`;
}

/** Unix seconds → "10 September 2026 at 4:30 pm IST"; em dash when unknown. */
function fmtIst(unixSeconds: number | null | undefined, withTime = true): string {
  if (unixSeconds == null || unixSeconds <= 0) return '&mdash;';
  const opts: Intl.DateTimeFormatOptions = withTime
    ? { timeZone: 'Asia/Kolkata', dateStyle: 'long', timeStyle: 'short' }
    : { timeZone: 'Asia/Kolkata', dateStyle: 'long' };
  return `${new Date(unixSeconds * 1000).toLocaleString('en-IN', opts)} IST`;
}

/** Green/red/grey pill — grey when the state could not be determined. */
function statePill(state: boolean | null, yes: string, no: string): string {
  if (state === null) {
    return `<span style="display:inline-block;background-color:#F3F4F6;color:#4B5563;font-size:11px;font-weight:700;padding:3px 10px;border-radius:20px;">Unknown</span>`;
  }
  const bg = state ? '#DCFCE7' : '#FEE2E2';
  const fg = state ? '#166534' : '#991B1B';
  return `<span style="display:inline-block;background-color:${bg};color:${fg};font-size:11px;font-weight:700;padding:3px 10px;border-radius:20px;">${state ? yes : no}</span>`;
}

// ─── Card-not-connected notification (sent to NOTIFY_EMAILS list) ────────────

export interface CardNotConnectedNotice {
  name: string;
  email: string;
  userId: string | number;
  /** Country code + contact number, or 'Not provided'. */
  phone: string;
  /** users.created_at, Unix seconds. */
  joinedAt: number | null;
  /** Whole days between signup and this notification firing. */
  daysSinceSignup: number;
  /** users.stripe_status at fire time — trialing / paused / null … */
  stripeStatus: string | null;
  /** null when the tenant DB could not be read. */
  amazonConnected: boolean | null;
}

/**
 * One-shot team alert: this account is N days old and still has no card Stripe
 * could charge. Separate from the daily digest on purpose — the digest is the
 * standing list, this is the "call them today" trigger.
 */
export async function sendCardNotConnectedNotification(notice: CardNotConnectedNotice): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;

  const rows: Array<[string, string]> = [
    ['Name',   escHtml(notice.name)],
    ['Email',  `<a href="mailto:${escHtml(notice.email)}" style="font-size:16px;color:#B3261E;text-decoration:none;">${escHtml(notice.email)}</a>`],
    ['Phone',  escHtml(notice.phone)],
    ['User ID', escHtml(String(notice.userId))],
    ['Signed up', `${fmtIst(notice.joinedAt)} &middot; ${notice.daysSinceSignup} day(s) ago`],
    ['Amazon connected', statePill(notice.amazonConnected, 'Connected', 'Not connected')],
    ['Billing status', escHtml(notice.stripeStatus ?? 'none')],
  ];

  const body = `${adminInfoCard(rows)}
            <table width="100%" cellpadding="0" cellspacing="0" style="border-left:4px solid #B3261E;background-color:#FEF2F2;border-radius:6px;">
              <tr><td style="padding:18px 24px;">
                <div style="font-size:10px;font-weight:700;color:#B3261E;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">Suggested next step</div>
                <div style="font-size:15px;color:#1F2937;line-height:1.6;">Call and offer a demo. No card on file means the trial ends in a paused subscription and the account locks itself out.</div>
              </td></tr>
            </table>`;

  try {
    const info = await send({
      from:    fromAddress(),
      to:      NOTIFY_EMAILS,
      subject: `No card on file after ${notice.daysSinceSignup} days - ${notice.name} (${notice.email})`,
      html:    adminShell({
        title:      'No Card On File, eStore Factory',
        badge:      'No Card On File',
        badgeBg:    '#FDE7E5',
        badgeColor: '#B3261E',
        heading:    'This account still has no payment method',
        intro:      'Sent once per account. The standing list of everyone in this state is in the daily digest.',
        body,
      }),
    });
    console.log(`[mail] card-not-connected notification sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send card-not-connected notification:`, err);
    throw err;
  }
}

// ─── Card connected notification (sent to NOTIFY_EMAILS list) ────────────────

export interface CardConnectedNotice {
  name: string;
  email: string;
  userId: string | number;
  /** e.g. "Visa ending 4242" — null when Stripe did not return the card detail. */
  card: string | null;
  /** How the card arrived: a new subscription, or added to one that already existed. */
  via: 'new_subscription' | 'existing_subscription';
  /** True when the account was paused for want of a card and this released it. */
  resumed: boolean;
}

/**
 * Team alert: this account now has a card Stripe can charge.
 *
 * The counterpart to sendCardNotConnectedNotification, and the reason it is worth
 * sending at all: the no-card alert and the daily digest both ask someone to chase an
 * account, and nothing until now told them to stop. Sent at the moment Stripe confirms
 * the card rather than from a sweep, so the follow-up list is never a day stale.
 */
export async function sendCardConnectedNotification(notice: CardConnectedNotice): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;

  const connectedAt = new Date().toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata', dateStyle: 'long', timeStyle: 'short',
  }) + ' IST';

  const rows: Array<[string, string]> = [
    ['Name',    escHtml(notice.name)],
    ['Email',   `<a href="mailto:${escHtml(notice.email)}" style="font-size:16px;color:#B3261E;text-decoration:none;">${escHtml(notice.email)}</a>`],
    ['User ID', escHtml(String(notice.userId))],
    ['Card',    escHtml(notice.card ?? 'Card details unavailable')],
    ['Added',   connectedAt],
    ['Context', notice.via === 'new_subscription'
      ? 'Card collected while starting a subscription'
      : 'Card added to an existing subscription'],
  ];

  const note = notice.resumed
    ? 'The subscription was paused for want of a card and has been resumed, the account is unlocked.'
    : 'No further action needed. Drop this account from any no-card follow-up list.';

  const body = `${adminInfoCard(rows)}
            <table width="100%" cellpadding="0" cellspacing="0" style="border-left:4px solid #16A34A;background-color:#F0FDF4;border-radius:6px;">
              <tr><td style="padding:18px 24px;">
                <div style="font-size:10px;font-weight:700;color:#166534;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">What this means</div>
                <div style="font-size:15px;color:#1F2937;line-height:1.6;">${escHtml(note)}</div>
              </td></tr>
            </table>`;

  try {
    const info = await send({
      from:    fromAddress(),
      to:      NOTIFY_EMAILS,
      subject: `Card connected - ${notice.name} (${notice.email})`,
      html:    adminShell({
        title:      'Card Connected, eStore Factory',
        badge:      '&#10003; Card Connected',
        badgeBg:    '#DCFCE7',
        badgeColor: '#166534',
        heading:    'This account now has a payment method',
        intro:      'Sent the moment Stripe confirms the card.',
        body,
      }),
    });
    console.log(`[mail] card-connected notification sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send card-connected notification:`, err);
    throw err;
  }
}

// ─── Daily ops digest (sent to NOTIFY_EMAILS list) ───────────────────────────

export type OpsDigestAccount = {
  userId: number;
  name: string;
  email: string;
  phone: string;
  /** 'Agency' | 'Seller' | 'Organization' */
  accountType: string;
  joinedAt: number | null;
  daysSinceSignup: number | null;
  stripeStatus: string | null;
  amazonConnected: boolean | null;
  cardOnFile: boolean | null;
};

export type OpsDigestPayload = {
  /** How far back the sweep looked, in days. */
  lookbackDays: number;
  /** Accounts examined before filtering. */
  reviewed: number;
  noAmazon: OpsDigestAccount[];
  noCard: OpsDigestAccount[];
  /** Rows dropped from the rendered tables because of the per-section cap. */
  omittedNoAmazon: number;
  omittedNoCard: number;
};

function digestRow(a: OpsDigestAccount): string {
  const age = a.daysSinceSignup != null ? `${a.daysSinceSignup}d ago` : '&mdash;';
  return `
              <tr>
                <td style="padding:14px 18px;border-bottom:1px solid #E5E7EB;vertical-align:top;">
                  <div style="font-size:14px;font-weight:700;color:#1F2937;">${escHtml(a.name)}</div>
                  <div style="font-size:13px;"><a href="mailto:${escHtml(a.email)}" style="color:#B3261E;text-decoration:none;">${escHtml(a.email)}</a></div>
                  <div style="font-size:12px;color:#4B5563;">${escHtml(a.phone)} &middot; ${escHtml(a.accountType)} &middot; #${a.userId}</div>
                </td>
                <td style="padding:14px 18px;border-bottom:1px solid #E5E7EB;vertical-align:top;font-size:12px;color:#4B5563;white-space:nowrap;">
                  <div style="color:#1F2937;font-weight:600;">${fmtIst(a.joinedAt, false)}</div>
                  <div>${age}</div>
                </td>
                <td style="padding:14px 18px;border-bottom:1px solid #E5E7EB;vertical-align:top;white-space:nowrap;">
                  <div style="margin-bottom:4px;">${statePill(a.amazonConnected, 'Amazon linked', 'No Amazon')}</div>
                  <div style="margin-bottom:4px;">${statePill(a.cardOnFile, 'Card on file', 'No card')}</div>
                  <div style="font-size:11px;color:#4B5563;">${escHtml(a.stripeStatus ?? 'no subscription')}</div>
                </td>
              </tr>`;
}

function digestSection(title: string, note: string, rows: OpsDigestAccount[], omitted: number): string {
  if (!rows.length) {
    return `<div style="font-size:13px;font-weight:700;color:#1F2937;margin:0 0 6px;">${title} &mdash; 0</div>
            <p style="margin:0 0 28px;font-size:13px;color:#4B5563;">Nobody in this state today.</p>`;
  }
  const more = omitted > 0
    ? `<p style="margin:8px 0 0;font-size:12px;color:#4B5563;">&hellip; and ${omitted} more not listed here.</p>`
    : '';
  return `<div style="font-size:13px;font-weight:700;color:#1F2937;margin:0 0 4px;">${title} &mdash; ${rows.length + omitted}</div>
            <p style="margin:0 0 12px;font-size:12px;color:#4B5563;">${note}</p>
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;overflow:hidden;margin-bottom:8px;">
              <tr>
                <td style="padding:10px 18px;background-color:#F9FAFB;font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;border-bottom:1px solid #E5E7EB;">Account</td>
                <td style="padding:10px 18px;background-color:#F9FAFB;font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;border-bottom:1px solid #E5E7EB;">Signed up</td>
                <td style="padding:10px 18px;background-color:#F9FAFB;font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;border-bottom:1px solid #E5E7EB;">State</td>
              </tr>${rows.map(digestRow).join('')}
            </table>${more}
            <div style="height:20px;"></div>`;
}

/**
 * The end-of-day roll-up. One email a day replaces a per-account drip: the two
 * lists below are the whole point, so they are rendered even when empty
 * (silence would be indistinguishable from a dead cron).
 */
export async function sendOpsDailyDigest(payload: OpsDigestPayload): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;

  const totalNoAmazon = payload.noAmazon.length + payload.omittedNoAmazon;
  const totalNoCard   = payload.noCard.length + payload.omittedNoCard;

  const summary = `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:8px;margin-bottom:28px;overflow:hidden;">
              <tr>
                <td style="padding:16px 10px;text-align:center;border-right:1px solid #E5E7EB;background-color:#F9FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Reviewed</div>
                  <div style="font-size:22px;font-weight:700;color:#1F2937;">${payload.reviewed}</div>
                </td>
                <td style="padding:16px 10px;text-align:center;border-right:1px solid #E5E7EB;background-color:#F9FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">No Amazon</div>
                  <div style="font-size:22px;font-weight:700;color:#CF2A21;">${totalNoAmazon}</div>
                </td>
                <td style="padding:16px 10px;text-align:center;background-color:#F9FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">No Card</div>
                  <div style="font-size:22px;font-weight:700;color:#991B1B;">${totalNoCard}</div>
                </td>
              </tr>
            </table>`;

  const body = `${summary}
            ${digestSection('Amazon not connected', 'Signed up but never linked both Seller Central and the Advertising API, they have no product to see yet.', payload.noAmazon, payload.omittedNoAmazon)}
            ${digestSection('No payment method', 'No card Stripe could charge. Their trial ends in a paused subscription unless someone adds one.', payload.noCard, payload.omittedNoCard)}`;

  const today = new Date().toLocaleString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'long' });

  try {
    const info = await send({
      from:    fromAddress(),
      to:      NOTIFY_EMAILS,
      subject: `Daily follow-up list - ${totalNoAmazon} without Amazon, ${totalNoCard} without a card (${today})`,
      html:    adminShell({
        title:      'Daily Follow-Up Digest, eStore Factory',
        badge:      'Daily Digest',
        badgeBg:    '#FDE7E5',
        badgeColor: '#B3261E',
        heading:    `Accounts to chase &mdash; ${today}`,
        intro:      `Signups from the last ${payload.lookbackDays} days. Agency-managed clients and admin accounts are excluded; an account can appear in both lists.`,
        body,
      }),
    });
    console.log(`[mail] ops digest sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send ops digest:`, err);
    throw err;
  }
}

// ─── AI progress report (team, weekly, PDF attached) ─────────────────────────

/** The team inboxes (NOTIFY_EMAILS); empty = every team notification is a no-op. */
export function teamRecipients(): string[] {
  return [...NOTIFY_EMAILS];
}

/**
 * The weekly AI progress report (services/ai-progress-report.service.ts): a short summary,
 * anything that hurt, and the full report as a PDF. Team email, so not logged.
 */
/** One list item: "Bids lowered: 7 worked, 2 no real change, 3 made it worse (58% worked)". */
function verdictLine(label: string, v: { worked: number; flat: number; worse: number }): string {
  const n = v.worked + v.flat + v.worse;
  if (!n) return `<li style="margin-bottom:4px;">${label}: none judged this week</li>`;
  return `<li style="margin-bottom:4px;">${label}: <strong style="color:#166534;">${v.worked} worked</strong>, ${v.flat} no real change, <strong style="color:#991B1B;">${v.worse} made it worse</strong> (${Math.round((v.worked / n) * 100)}% worked)</li>`;
}

export async function sendAiProgressReport(payload: {
  from: string;
  to: string;
  totals: {
    accounts: number; failed: number; changes: number; raised: number; lowered: number; worked: number; flat: number; worse: number; hurt: string[];
    judged: { lowered: { worked: number; flat: number; worse: number }; raised: { worked: number; flat: number; worse: number } };
  };
  engineChanges: string[];
  pdf: Buffer;
}): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  const t = payload.totals;
  const li = (items: string[], color: string) => items.map((x) => `<li style="margin-bottom:4px;color:${color};">${escHtml(x)}</li>`).join('');
  const body = `
    <p style="font-size:14px;color:#1F2937;margin:0 0 12px;">${t.accounts} account${t.accounts === 1 ? '' : 's'} with AI activity${t.failed ? ` (${t.failed} could not be read)` : ''}. The AI made <strong>${t.changes}</strong> bid change${t.changes === 1 ? '' : 's'}: ${t.raised} raised, ${t.lowered} lowered.</p>
    <p style="font-size:14px;color:#1F2937;margin:0 0 6px;">Verdicts reached this week, on earlier changes (a change is judged 7 or more days after it is made):</p>
    <ul style="margin:0 0 6px;padding-left:20px;font-size:14px;color:#1F2937;">
      ${verdictLine('Bids lowered', t.judged.lowered)}
      ${verdictLine('Bids raised', t.judged.raised)}
    </ul>
    <p style="font-size:12px;color:#4B5563;margin:0 0 12px;">This week's own changes are still being measured${t.worked + t.flat + t.worse ? ` (${t.worked} worked, ${t.flat} no real change, ${t.worse} made it worse so far)` : ''}.</p>
    ${t.hurt.length
      ? `<p style="font-size:13px;font-weight:700;color:#991B1B;margin:0 0 2px;">Where the AI hurt</p><p style="font-size:12px;color:#4B5563;margin:0 0 6px;">Measured over every AI change with 14 full days of results, not only this week's, against keywords the AI did not change.</p><ul style="margin:0 0 12px;padding-left:20px;font-size:13px;">${li(t.hurt.slice(0, 20), '#991B1B')}</ul>`
      : '<p style="font-size:13px;color:#166534;margin:0 0 12px;">No account where the AI&#39;s changes did more harm than good.</p>'}
    ${payload.engineChanges.length
      ? `<p style="font-size:13px;font-weight:700;color:#1F2937;margin:0 0 6px;">Engine changes in this period</p><ul style="margin:0 0 12px;padding-left:20px;font-size:13px;">${li(payload.engineChanges, '#374151')}</ul>`
      : ''}
    <p style="font-size:12px;color:#4B5563;margin:0;">Every change with its reason and effect is in the attached PDF.</p>`;
  try {
    const info = await send({
      from:    fromAddress(),
      to:      NOTIFY_EMAILS,
      subject: `AI progress ${payload.from} to ${payload.to}: ${t.changes} changes; judged this week ${t.judged.lowered.worked + t.judged.raised.worked} worked, ${t.judged.lowered.worse + t.judged.raised.worse} worse${t.hurt.length ? `, ${t.hurt.length} account${t.hurt.length === 1 ? '' : 's'} hurt` : ''}`,
      html: adminShell({
        title:      'AI progress, eStore Factory',
        badge:      'AI progress',
        badgeBg:    t.hurt.length ? '#FEE2E2' : '#DCFCE7',
        badgeColor: t.hurt.length ? '#991B1B' : '#166534',
        heading:    `AI progress, ${payload.from} to ${payload.to}`,
        intro:      'What the AI did across every account it manages, and what came of it.',
        body,
      }),
      attachments: [{ filename: `ai-progress-${payload.from}-to-${payload.to}.pdf`, content: payload.pdf, contentType: 'application/pdf' }],
    });
    console.log(`[mail] AI progress report sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error('[mail] Failed to send AI progress report:', err);
    throw err;
  }
}

// ─── Integration complete (sent to the user once the full backfill lands) ────

export type IntegrationSummary = {
  /** Report files that finished for the onboarding backlog. */
  reports: number;
  /** Advertising data coverage now in the account (yyyy-mm-dd), when known. */
  fromDate: string | null;
  toDate: string | null;
  /** Marketplaces with a live credential. */
  marketplaces: number;
};

/**
 * The "we have finished integrating everything" email. Only large accounts get
 * it: a small one is fully integrated by the time the data-arrived email goes
 * out, and saying it twice would be noise (see integration-complete-email.service).
 */
export async function sendIntegrationCompleteEmail(
  email: string,
  name: string,
  userId: string | number,
  summary: IntegrationSummary | null,
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;

  const range = summary?.fromDate && summary.toDate
    ? `${summary.fromDate} &rarr; ${summary.toDate}`
    : null;

  const statsSection = summary && (summary.reports > 0 || range)
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E5E7EB;border-radius:10px;overflow:hidden;margin-bottom:28px;">
      <tr>
        <td style="padding:16px 10px;text-align:center;border-right:1px solid #E5E7EB;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Report Files Integrated</div>
          <div style="font-size:20px;font-weight:700;color:#1F2937;">${summary.reports.toLocaleString('en-US')}</div>
        </td>
        <td style="padding:16px 10px;text-align:center;${range ? 'border-right:1px solid #E5E7EB;' : ''}">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Marketplaces</div>
          <div style="font-size:20px;font-weight:700;color:#B3261E;">${summary.marketplaces}</div>
        </td>
        ${range ? `<td style="padding:16px 10px;text-align:center;">
          <div style="font-size:10px;font-weight:700;color:#6B7280;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Data Coverage</div>
          <div style="font-size:14px;font-weight:700;color:#1F2937;">${range}</div>
        </td>` : ''}
      </tr>
    </table>`
    : '';

  const body = `
    <table width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding-bottom:24px;">
      <table cellpadding="0" cellspacing="0"><tr><td style="width:60px;height:60px;background-color:#DCFCE7;border-radius:50%;text-align:center;vertical-align:middle;">
        <span style="font-size:28px;line-height:60px;color:#15803D;">&#10003;</span>
      </td></tr></table>
    </td></tr></table>
    <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#1F2937;text-align:center;">${firstName}, your account is fully integrated</h1>
    <p style="margin:0 0 28px;font-size:15px;color:#4B5563;text-align:center;line-height:1.7;">Amazon hands over historical reports a few files at a time, and yours is a large account &mdash; so we kept pulling in the background after your dashboard first went live. That&rsquo;s now finished: every report we requested has landed.</p>
    <hr style="border:none;border-top:1px solid #E5E7EB;margin:0 0 24px;">
    ${statsSection}
    <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:32px;">
      <tr><td style="padding:12px 0;border-bottom:1px solid #F5F5F5;">
        <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Full-history reporting</div>
        <div style="font-size:13px;color:#4B5563;line-height:1.5;">Trends, placements and search terms now cover your whole date range, not just the last few days.</div>
      </td></tr>
      <tr><td style="padding:12px 0;border-bottom:1px solid #F5F5F5;">
        <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Automation on real numbers</div>
        <div style="font-size:13px;color:#4B5563;line-height:1.5;">Your rules and AI strategies now evaluate against a complete 30-day window, so bid changes are based on the full picture.</div>
      </td></tr>
      <tr><td style="padding:12px 0;">
        <div style="font-size:14px;font-weight:600;color:#1F2937;margin-bottom:3px;">Organic vs paid</div>
        <div style="font-size:13px;color:#4B5563;line-height:1.5;">With order data integrated, TACoS and total-sales reporting are accurate.</div>
      </td></tr>
    </table>
    ${ctaButton('Open Your Dashboard &#8594;', appUrl)}
    ${demoBlock(userId, 'integration-complete')}`;

  try {
    const info = await send({
      from:    fromAddress(),
      to:      email,
      logAs:   'Integration complete',
      subject:      `${firstName}, we have finished integrating your Amazon data`,
      html:         sequenceBase('Integration Complete', body, unsubscribeUrl(userId)),
      listUnsubUrl: unsubscribeUrl(userId),
    });
    console.log(`[mail] integration-complete sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] integration-complete failed for ${email}:`, err);
    throw err;
  }
}

// ─── Account-at-risk notification (sent to NOTIFY_EMAILS list) ───────────────
//
// The two ways an account churns without anyone clicking "cancel":
//  • the trial ends with no card, so Stripe pauses the subscription and the
//    account locks itself out (the ONLY churn event in no-card launch mode);
//  • a renewal payment fails and Stripe starts its retry schedule.
// Neither reaches sendSubscriptionCancelledNotification, so without this the
// recovery call never happens.

export type AccountRiskKind = 'trial_ended_no_card' | 'payment_failed';

export interface AccountAtRiskNotice {
  kind: AccountRiskKind;
  name: string;
  email: string;
  userId: string | number;
  /** Country code + contact number, or 'Not provided'. */
  phone: string;
  /** users.created_at, Unix seconds. */
  joinedAt: number | null;
  /** Package display name, when it could be resolved. */
  plan: string | null;
  /** Formatted recurring price, e.g. "USD 79.00 / month". Null for a trial. */
  price: string | null;
  stripeStatus: string | null;
  /** null when the tenant DB could not be read. */
  amazonConnected: boolean | null;
  /** payment_failed only — what Stripe could not collect. */
  amountDue?: string | null;
  /** payment_failed only — which attempt this was. */
  attemptCount?: number | null;
  /** payment_failed only — Unix seconds of Stripe's next retry, null when it has given up. */
  nextAttemptAt?: number | null;
  /** payment_failed only — Stripe-hosted invoice the customer can pay directly. */
  invoiceUrl?: string | null;
}

const RISK_COPY: Record<
  AccountRiskKind,
  { badge: string; badgeBg: string; badgeColor: string; heading: string; intro: string; what: string; nextStep: string }
> = {
  trial_ended_no_card: {
    badge:      'Trial Ended &mdash; Account Locked',
    badgeBg:    '#FEE2E2',
    badgeColor: '#991B1B',
    heading:    'A trial just ended with no card on file',
    intro:      'Nobody cancelled. Stripe had nothing to charge, so it paused the subscription and the account is locked out of the product as of now.',
    what:       'Trial ended with no payment method &mdash; Stripe paused the subscription',
    nextStep:   'Recovery call. Adding a card from the billing page resumes the subscription immediately and unlocks the account &mdash; no new checkout needed.',
  },
  payment_failed: {
    badge:      'Payment Failed',
    badgeBg:    '#FDE7E5',
    badgeColor: '#B3261E',
    heading:    'A renewal payment failed',
    intro:      'Stripe could not charge the card on file. It will keep retrying for a few weeks and then cancel the subscription, so there is a window to save this one.',
    what:       'Stripe could not charge the card on file',
    nextStep:   'Recovery call before the retries run out. The hosted invoice link below can be sent straight to the customer to pay without logging in.',
  },
};

/**
 * Fires once per transition INTO the at-risk state — the caller compares the
 * previous `users.stripe_status` against the new one, so Stripe retrying the
 * same failed invoice four times still costs the team a single email.
 */
export async function sendAccountAtRiskNotification(notice: AccountAtRiskNotice): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  const copy = RISK_COPY[notice.kind];

  const rows: Array<[string, string]> = [
    ['Name',   escHtml(notice.name)],
    ['Email',  `<a href="mailto:${escHtml(notice.email)}" style="font-size:16px;color:#B3261E;text-decoration:none;">${escHtml(notice.email)}</a>`],
    ['Phone',  escHtml(notice.phone)],
    ['User ID', escHtml(String(notice.userId))],
    ['Plan', notice.price
      ? `${escHtml(notice.plan ?? 'Unknown')} &mdash; ${escHtml(notice.price)}`
      : escHtml(notice.plan ?? 'Unknown')],
    ['What happened', copy.what],
  ];

  if (notice.kind === 'payment_failed') {
    if (notice.amountDue) rows.push(['Amount due', escHtml(notice.amountDue)]);
    const attempt = notice.attemptCount ? `Attempt ${notice.attemptCount}` : 'First attempt';
    const retry = notice.nextAttemptAt
      ? `${attempt} &middot; next retry ${fmtIst(notice.nextAttemptAt, false)}`
      : `${attempt} &middot; <strong style="color:#991B1B;">no further retries &mdash; the subscription will be cancelled</strong>`;
    rows.push(['Stripe retries', retry]);
  }

  rows.push(['Signed up', fmtIst(notice.joinedAt)]);
  // Whether they ever got the product working is the single most useful thing to
  // know before the call: a connected account churned on price or habit, an
  // unconnected one never saw the product at all.
  rows.push(['Amazon connected', statePill(notice.amazonConnected, 'Connected', 'Never connected')]);
  rows.push(['Billing status', escHtml(notice.stripeStatus ?? 'none')]);

  const payLink = notice.kind === 'payment_failed' && notice.invoiceUrl
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:28px;"><tr><td>
                <a href="${escHtml(notice.invoiceUrl)}" style="display:inline-block;background-color:#B3261E;color:#FFFFFF;text-decoration:none;font-size:13px;font-weight:700;padding:10px 24px;border-radius:6px;">Open the Stripe invoice</a>
              </td></tr></table>`
    : '';

  const body = `${adminInfoCard(rows)}${payLink}
            <table width="100%" cellpadding="0" cellspacing="0" style="border-left:4px solid #B3261E;background-color:#FEF2F2;border-radius:6px;">
              <tr><td style="padding:18px 24px;">
                <div style="font-size:10px;font-weight:700;color:#B3261E;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:6px;">Suggested next step</div>
                <div style="font-size:15px;color:#1F2937;line-height:1.6;">${copy.nextStep}</div>
              </td></tr>
            </table>`;

  const subject = notice.kind === 'trial_ended_no_card'
    ? `Trial ended without a card - ${notice.name} (${notice.email})`
    : `Payment failed${notice.amountDue ? ` (${notice.amountDue})` : ''} - ${notice.name} (${notice.email})`;

  try {
    const info = await send({
      from:    fromAddress(),
      to:      NOTIFY_EMAILS,
      subject,
      html:    adminShell({
        title:      'Account At Risk, eStore Factory',
        badge:      copy.badge,
        badgeBg:    copy.badgeBg,
        badgeColor: copy.badgeColor,
        heading:    copy.heading,
        intro:      copy.intro,
        body,
      }),
    });
    console.log(`[mail] account-at-risk (${notice.kind}) sent to ${NOTIFY_EMAILS.join(', ')}, messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send account-at-risk notification:`, err);
    throw err;
  }
}

// ─── Weekly AI summary (accounts the automation is actually running) ─────────

/**
 * The second weekly email for a seller who has handed bid management over.
 *
 * It accompanies the ordinary weekly report rather than replacing it, because the two answer
 * different questions and both are wanted. That one is the account's own Amazon numbers —
 * what is there, whatever caused it. This one is what the automation did about them. Drop the
 * first and a seller loses figures they still check; send only the first and the thing they
 * are paying for stays invisible.
 *
 * The subjects are deliberately unalike — one names a date range, this one names a count of
 * changes — so two emails arriving together read as two reports rather than a duplicate
 * send.
 *
 * WHAT IT WILL NOT CLAIM:
 *
 *  - Sales growth appears only when sales grew, and says plainly that it is the account's own
 *    total against the previous week rather than the automation's doing. There is no "sales
 *    fell" line: this reports what the automation DID, and a market that moved against the
 *    seller is not something it did. Claiming the good weeks while staying silent on the bad
 *    ones would be the dishonest version, so the figure is labelled rather than dropped.
 *  - Blocked spend is measured BACKWARDS — what those exact terms already took with nothing
 *    to show for it — never projected forwards as "this will save you X a month". The
 *    projection is a guess dressed as a fact, and the first seller whose blocked term would
 *    have converted next week is owed better than that.
 *
 * One email per marketplace, like the report it replaces: the figures are per-marketplace and
 * in that marketplace's own currency, and adding dollars to yen to save an email would be
 * arithmetic nobody asked for.
 */
export async function sendAiWeeklySummaryEmail(
  email: string,
  name: string,
  digest: {
    marketplace_name: string;
    currency: string;
    week_start: string;
    week_end: string;
    bid_changes: number;
    bids_raised: number;
    bids_lowered: number;
    campaigns_touched: number;
    strategies_running: number;
    keywords_added: number;
    keywords_negated: number;
    wasted_spend_blocked: number;
    blocked_terms: Array<{ term: string; spend: number; clicks: number }>;
    products_paused: number;
    products_resumed: number;
    /** Optional: digests built before harvest campaigns existed have none. */
    harvest_campaigns?: Array<{ name: string; budget: number; keywords: number }>;
    sales_growth: { this_week: number; last_week: number; pct: number } | null;
    acos: { this_week: number | null; last_week: number | null } | null;
    /** Optional: an Ask me first plan waiting for approval (older digests have none). */
    approval_waiting?: { campaigns: number | null; meanwhile?: string } | null;
  },
  userId?: string | number,
): Promise<void> {
  const firstName = name.split(' ')[0] ?? name;
  const money = (n: number): string =>
    `${digest.currency}${n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  const num = (n: number): string => n.toLocaleString('en-US');
  const fmtDay = (d: string): string =>
    new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', timeZone: 'UTC' });
  const range = `${fmtDay(digest.week_start)} &ndash; ${fmtDay(digest.week_end)} ${digest.week_end.slice(0, 4)}`;

  /** One line of the summary, rendered only when it has something to say. */
  const line = (text: string): string =>
    `<tr><td style="padding:9px 0;border-bottom:1px solid #F3F4F6;font-size:14px;color:#374151;line-height:1.6;">
       <span style="display:inline-block;width:16px;color:#B3261E;">&bull;</span>${text}
     </td></tr>`;

  const lines: string[] = [];

  if (digest.bid_changes > 0) {
    lines.push(line(`<strong>${num(digest.bid_changes)} bid changes</strong> across ${num(digest.campaigns_touched)} targets` +
      ` &mdash; ${num(digest.bids_raised)} raised, ${num(digest.bids_lowered)} lowered.`));
  }
  if (digest.keywords_added > 0) {
    lines.push(line(`<strong>${num(digest.keywords_added)} new keyword${digest.keywords_added === 1 ? '' : 's'}</strong>` +
      ` promoted from search terms that were already converting.`));
  }
  if (digest.keywords_negated > 0) {
    lines.push(line(`<strong>${num(digest.keywords_negated)} search term${digest.keywords_negated === 1 ? '' : 's'} blocked</strong>` +
      ` for taking clicks without a sale.`));
  }
  if (digest.products_paused > 0 || digest.products_resumed > 0) {
    const bits: string[] = [];
    if (digest.products_paused > 0) bits.push(`${num(digest.products_paused)} paused on low stock`);
    if (digest.products_resumed > 0) bits.push(`${num(digest.products_resumed)} back on after restock`);
    lines.push(line(`<strong>Stock guard:</strong> ${bits.join(', ')}.`));
  }
  const harvestCampaigns = digest.harvest_campaigns ?? [];
  if (harvestCampaigns.length) {
    const shown = harvestCampaigns.slice(0, 3)
      .map((c) => `&ldquo;${escapeHtml(c.name)}&rdquo; (${money(c.budget)}/day)`).join(', ');
    const more = harvestCampaigns.length > 3 ? ` and ${num(harvestCampaigns.length - 3)} more` : '';
    lines.push(line(`<strong>${num(harvestCampaigns.length)} harvest campaign${harvestCampaigns.length === 1 ? '' : 's'} created</strong>` +
      ` for search terms that sold in automatic campaigns: ${shown}${more}.`));
  }

  // The headline figure, and the one most worth getting right. Shown only when there is a
  // real sum behind it — a "0.00 saved" badge would be worse than no badge.
  const termRows = digest.blocked_terms
    .map((t) =>
      `<tr>
         <td style="padding:5px 0;font-size:13px;color:#166534;">&ldquo;${escapeHtml(t.term)}&rdquo;</td>
         <td style="padding:5px 0;font-size:13px;color:#15803D;text-align:right;white-space:nowrap;">${money(t.spend)} &middot; ${num(t.clicks)} clicks</td>
       </tr>`)
    .join('');

  const wasteBlock = digest.wasted_spend_blocked > 0
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F0FDF4;border:1px solid #BBF7D0;border-radius:10px;margin:24px 0;">
         <tr><td style="padding:20px 24px;">
           <div style="font-size:11px;font-weight:700;color:#15803D;text-transform:uppercase;letter-spacing:1px;">Spend stopped</div>
           <div style="font-size:30px;font-weight:700;color:#166534;margin:8px 0 6px;">${money(digest.wasted_spend_blocked)}</div>
           <p style="margin:0;font-size:13px;color:#15803D;line-height:1.6;">
             That is what the ${num(digest.keywords_negated)} term${digest.keywords_negated === 1 ? '' : 's'} blocked this week
             had already spent over the previous 30 days, without a single sale between them.
           </p>
           ${termRows ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin-top:14px;">${termRows}</table>` : ''}
         </td></tr>
       </table>`
    : '';

  const growthBlock = digest.sales_growth
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F9FAFB;border:1px solid #E5E7EB;border-radius:10px;margin:0 0 24px;">
         <tr><td style="padding:18px 24px;">
           <div style="font-size:11px;font-weight:700;color:#4B5563;text-transform:uppercase;letter-spacing:1px;">Sales, week on week</div>
           <div style="font-size:24px;font-weight:700;color:#12B76A;margin:8px 0 4px;">
             ${money(digest.sales_growth.this_week)}
             <span style="font-size:15px;color:#15803D;">&#9650; ${digest.sales_growth.pct}%</span>
           </div>
           <p style="margin:0;font-size:12px;color:#4B5563;line-height:1.6;">
             Against ${money(digest.sales_growth.last_week)} the week before. This is your account&rsquo;s
             total across every campaign &mdash; season, stock and pricing move it too.
           </p>
         </td></tr>
       </table>`
    : '';

  const acosLine = digest.acos?.this_week != null && digest.acos.last_week != null
    ? `<p style="margin:0 0 24px;font-size:13px;color:#4B5563;line-height:1.7;">
         ACoS this week was <strong style="color:#374151;">${digest.acos.this_week}%</strong>,
         against ${digest.acos.last_week}% the week before.
       </p>`
    : '';

  const totalChanges = digest.bid_changes + digest.keywords_added + digest.keywords_negated;
  const waiting = digest.approval_waiting ?? null;
  const waitingCampaigns = waiting?.campaigns != null
    ? `${num(waiting.campaigns)} campaign${waiting.campaigns === 1 ? '' : 's'}`
    : 'your campaigns';
  // Shown first: the plan an Ask me first seller has not approved yet, and what runs meanwhile.
  const approvalBlock = waiting
    ? `<table width="100%" cellpadding="0" cellspacing="0" style="background-color:#FEF2F2;border:1px solid #FECACA;border-radius:10px;margin:0 0 22px;">
         <tr><td style="padding:18px 24px;">
           <div style="font-size:11px;font-weight:700;color:#B3261E;text-transform:uppercase;letter-spacing:1px;">Waiting for your approval</div>
           <p style="margin:8px 0 0;font-size:14px;color:#374151;line-height:1.6;">
             Autopilot has a plan for ${waitingCampaigns}. You chose &ldquo;Ask me first&rdquo;, so it waits for you to approve it
             on the Autopilot page. ${escHtml(waiting.meanwhile ?? 'Nothing changes on Amazon until you approve it.')}
           </p>
         </td></tr>
       </table>`
    : '';

  const body = `
    <h1 style="margin:0 0 6px;font-size:22px;font-weight:700;color:#1F2937;">What your automation did this week</h1>
    <p style="margin:0 0 4px;font-size:13px;color:#6B7280;">${range} &middot; ${escapeHtml(digest.marketplace_name)}</p>
    <p style="margin:16px 0 22px;font-size:15px;color:#4B5563;line-height:1.7;">
      Hi ${escapeHtml(firstName)}, ${waiting && totalChanges === 0 ? 'Autopilot did not change anything on your account this week: it is waiting for your approval' : 'here is everything eStore Factory changed on your account this week'}${
        digest.strategies_running > 0 && !(waiting && totalChanges === 0)
          ? `, across ${num(digest.strategies_running)} running ${digest.strategies_running === 1 ? 'strategy' : 'strategies'}`
          : ''
      }.
    </p>

    ${approvalBlock}

    ${lines.length ? `<table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:8px;">
      ${lines.join('')}
    </table>` : ''}

    ${wasteBlock}
    ${growthBlock}
    ${acosLine}

    ${ctaButton(waiting ? 'Review the plan &#8594;' : 'See every change &#8594;', `${appUrl.replace('/dashboard', '')}/automation/autopilot`)}

    <p style="margin:22px 0 0;font-size:12px;color:#6B7280;line-height:1.6;">
      Every change above can be reviewed &mdash; and undone &mdash; from the Autopilot page.
    </p>`;

  try {
    const info = await send({
      from: fromAddress(),
      to: email,
      logAs: AI_WEEKLY_SUMMARY_EMAIL_NAME,
      // A plan waiting always leads: the waste cuts made meanwhile must not read as the AI being at work.
      subject: waiting
        ? (totalChanges > 0
          ? `Autopilot cut wasted spend with ${num(totalChanges)} changes this week. Your plan still needs your approval`
          : 'Approval needed: your Autopilot plan is still waiting for you')
        : `eStore Factory made ${num(totalChanges)} changes for you this week`,
      html: sequenceBase('Your weekly automation summary', body, userId != null ? unsubscribeUrl(userId) : undefined),
      listUnsubUrl: userId != null ? unsubscribeUrl(userId) : undefined,
    });
    console.log(`[mail] ai-weekly-summary sent to ${email} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] ai-weekly-summary failed for ${email}:`, err);
    throw err;
  }
}

/**
 * Minimal HTML escape for the one thing in this email that is not ours: a seller's own
 * search terms, which arrive from Amazon and go straight into the markup. An apostrophe in
 * "jeep soft top o'ring" is harmless; a stray angle bracket would break the layout, and
 * anything worse would be a hole.
 */
/** escHtml after String(), so a null or number that slips through is escaped, not thrown on. */
function escapeHtml(raw: string): string {
  return escHtml(String(raw));
}

// ─── Account manager invitation ──────────────────────────────────────────────

/** Base URL of the web app (APP_URL points at /dashboard by default). */
export function appBaseUrl(): string {
  return appUrl.replace(/\/dashboard\/?$/, '');
}

export async function sendAccountManagerInviteEmail(input: {
  to: string;
  name: string;
  inviterName: string;
  link: string;
  expiresInDays: number;
}): Promise<void> {
  const firstName = escapeHtml(input.name.split(' ')[0] || input.name);
  const inviter = escapeHtml(input.inviterName || 'The eStore Factory team');
  const body = `
    <h1 style="margin:0 0 10px;font-size:24px;font-weight:700;color:#1F2937;">You're invited as an Account Manager</h1>
    <p style="margin:0 0 16px;font-size:15px;color:#4B5563;line-height:1.7;">Hi ${firstName}, ${inviter} has invited you to manage Amazon advertising accounts on eStore Factory.</p>
    <p style="margin:0 0 24px;font-size:15px;color:#4B5563;line-height:1.7;">Accept the invitation to set your password. After that you can sign in with this email address and open the accounts assigned to you.</p>
    ${ctaButton('Accept invitation &#8594;', input.link)}
    <p style="margin:24px 0 0;font-size:13px;color:#6B7280;text-align:center;">This link works once and expires in ${input.expiresInDays} days. If you were not expecting it, you can ignore this email.</p>`;

  try {
    const info = await send({
      from:    fromAddress(),
      to:      input.to,
      logAs:   'Account manager invite',
      subject: 'You have been invited to eStore Factory as an Account Manager',
      html:    sequenceBase('Account Manager Invitation', body),
    });
    console.log(`[mail] account-manager invite sent to ${input.to} - ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] account-manager invite failed for ${input.to}:`, err);
    throw err;
  }
}

// ─── Scheduled reports (a saved PPC audit sent on a schedule, list #93) ──────

export async function sendScheduledReportEmail(payload: {
  to: string[];
  account: string;
  marketplace: string;
  name: string;
  period: { from: string; to: string };
  schedule: string;
  kindLabel: string;
  attachment: { filename: string; content: Buffer; contentType: string };
  /** An agency's name and colours (list #94); missing = the eStore Factory look. */
  brand?: { name: string; primary: string; accent: string } | null;
}): Promise<void> {
  const title = payload.name || 'PPC audit';
  const brand = payload.brand ?? null;
  const brandName = brand?.name ?? FROM_NAME;
  const titleColor = brand?.primary ?? '#111827';
  // An agency's report carries its own name and colours; otherwise the eStore Factory header (logo, red line).
  const header = brand
    ? `<td style="background-color:${brand.primary};padding:18px 32px;border-radius:12px 12px 0 0;font-size:22px;font-weight:bold;color:${brand.accent};">${escHtml(brand.name)}</td>`
    : `<td style="${HEADER_CELL}padding:18px 32px;">${esfLogoImg()}</td>`;
  const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1.0"><title>${escHtml(title)}</title></head>
<body style="margin:0;padding:0;background-color:#F1F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F1F4F8;padding:32px 16px;"><tr><td align="center">
    <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
      <tr>${header}</tr>
      <tr><td style="background-color:#FFFFFF;padding:32px;border-radius:0 0 12px 12px;">
        <h1 style="margin:0 0 8px;font-size:20px;color:${titleColor};">${escHtml(title)}</h1>
        <p style="margin:0 0 16px;font-size:14px;color:#64748B;line-height:1.6;">${escHtml(payload.account)}, ${escHtml(payload.marketplace)}<br>${escHtml(payload.period.from)} to ${escHtml(payload.period.to)}</p>
        <p style="margin:0 0 16px;font-size:14px;color:#111827;line-height:1.6;">The latest PPC audit is attached as a ${escHtml(payload.kindLabel)}: spend and sales against the period before, wasted search terms, match types, budgets and what to do next.</p>
        <p style="margin:0;font-size:12px;color:#64748B;line-height:1.6;">Sent ${escHtml(payload.schedule)}. To change or stop it, ask ${escHtml(brand ? brandName : 'your eStore Factory contact')}.</p>
      </td></tr>
    </table>
  </td></tr></table>
</body></html>`;
  try {
    const info = await send({
      from: fromAddress(brandName),
      to: payload.to,
      subject: `${title}: ${payload.account} (${payload.marketplace}), ${payload.period.from} to ${payload.period.to}`,
      html,
      attachments: [payload.attachment],
      logAs: 'Scheduled report',
    });
    console.log(`[mail] scheduled report sent to ${payload.to.length} address(es), messageId: ${info.messageId}`);
  } catch (err) {
    console.error('[mail] Failed to send scheduled report:', err);
    throw err;
  }
}
