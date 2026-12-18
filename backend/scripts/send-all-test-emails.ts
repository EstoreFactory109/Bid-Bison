/**
 * Sends EVERY Bid Bison email, one by one, to ONE test address, so the
 * eStore Factory look (logo, red and white theme, From support@estorefactory.com,
 * no product name) can be checked in a real inbox.
 *
 * Usage (from backend/):
 *   npx tsx scripts/send-all-test-emails.ts --dry              render everything, send nothing
 *   npx tsx scripts/send-all-test-emails.ts --send             send for real
 *   npx tsx scripts/send-all-test-emails.ts --send --only=otp,flow1   (key prefix filter)
 *   Options: --to=<address> (default ayanm102435@gmail.com)  --delay=<ms> (default 1500)
 *            --out=<dir>  also write each email's HTML there (logo as a local file) for a browser preview
 *
 * Every message is also checked (dry or not): no product name (Bid Bison / SellerQI / Refunzo)
 * in the subject, the visible HTML (href / src values and comments aside) or the plain text
 * (URLs aside); an HTML email shows the eStore Factory logo (cid:esf-logo@estorefactory) and
 * carries it as an inline attachment; From is an eStore Factory address. A failed check makes
 * the row FAILED. Sign-in / account emails eStore Factory now sends are listed as SKIPPED.
 *   SMTP settings come from backend/.env (dotenv); set DOTENV_CONFIG_PATH to use another file.
 *
 * SAFETY
 *  - nodemailer.createTransport is wrapped BEFORE mail.service is imported, so every
 *    message mail.service sends goes through rewrite(): to is forced to the test address,
 *    cc / bcc / envelope are removed, and the subject is prefixed "[n/N key]".
 *  - rewrite() then asserts that no other address is left in to / cc / bcc / envelope, and
 *    after an SMTP send the accepted / envelope recipients are checked again.
 *  - NOTIFY_EMAILS (team recipients) is set to the test address before the import, and the
 *    admin / support addresses the sample data uses are the test address too.
 *  - The first thing the script does is a dry probe that proves mail.service really goes
 *    through the wrapper; if it does not, nothing is sent.
 *  - No database: the email-log write and the Google Drive copy are stubbed, all data is
 *    fixed sample data. Nothing is read from or written to any DB.
 *  - SMTP credentials are never printed; error text is scrubbed of them.
 */

import 'dotenv/config';
import { mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { fileURLToPath } from 'node:url';
import nodemailer from 'nodemailer';

// ─── Arguments ────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const hit = args.find((a) => a === `--${name}` || a.startsWith(`--${name}=`));
  return hit === undefined ? undefined : hit.split('=').slice(1).join('=');
};
const SEND = args.includes('--send');
const DRY = !SEND;
const TEST_TO = (flag('to') || 'ayanm102435@gmail.com').trim().toLowerCase();
const DELAY_MS = Number(flag('delay') || 1500);
const ONLY = (flag('only') || '').split(',').map((s) => s.trim()).filter(Boolean);
const OUT_DIR = flag('out') ? resolve(flag('out')!) : null;
if (OUT_DIR) mkdirSync(OUT_DIR, { recursive: true });

if (!args.includes('--dry') && !SEND) {
  console.error('Pass --dry (render only) or --send (send for real).');
  process.exit(1);
}
if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(TEST_TO)) {
  console.error('--to must be one plain email address.');
  process.exit(1);
}

// Team recipients are read when mail.service loads, so set them first.
process.env['NOTIFY_EMAILS'] = TEST_TO;

// ─── The safety wrapper around nodemailer ────────────────────────────────────

interface Outcome { ok: boolean; from: string; subject: string; response?: string; error?: string }

let current = { n: 0, total: 0, key: '', seq: 0 };
let currentOutcomes: Outcome[] = [];
let interceptedCount = 0;
let forceDry = false; // the start-up probe never sends
const secrets = [process.env['SMTP_PASSWORD'], process.env['SMTP_USER_NAME']].filter((s): s is string => !!s);

const scrub = (text: string): string => secrets.reduce((t, s) => t.split(s).join('***'), text);

// ─── The eStore Factory checks every message must pass ───────────────────────

const PRODUCT_NAME = /bid ?bison|seller ?qi|refunzo/i;
const LOGO_SRC = 'cid:esf-logo@estorefactory';
/** Emoji (literal, or as a decimal / hex HTML entity) and the variation selector. Mails are plain and professional: none allowed. */
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2705}\u{2728}\u{274C}\u{2B50}\u{FE0F}]/u;
const EMOJI_ENTITY = /&#(?:x([0-9a-f]+)|(\d+));/gi;
const hasEmoji = (s: string): boolean =>
  EMOJI.test(s) ||
  [...s.matchAll(EMOJI_ENTITY)].some((m) => EMOJI.test(String.fromCodePoint(m[1] ? parseInt(m[1], 16) : Number(m[2]))));
const LOGO_FILE = fileURLToPath(new URL('../assets/esf-logo.png', import.meta.url));

/** What a reader sees of the HTML: no comments, no href / src values, no <head>. */
function visibleHtml(html: string): string {
  return html.replace(/<head[\s\S]*?<\/head>/gi, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\s(href|src)="[^"]*"/gi, '');
}

function auditMessage(msg: nodemailer.SendMailOptions): string[] {
  const problems: string[] = [];
  const subject = String(msg.subject ?? '');
  const html = msg.html ? String(msg.html) : '';
  const text = msg.text ? String(msg.text) : '';
  const from = typeof msg.from === 'string' ? msg.from : JSON.stringify(msg.from ?? '');
  if (PRODUCT_NAME.test(subject)) problems.push(`subject names the product: "${subject}"`);
  if (hasEmoji(subject)) problems.push(`subject has an emoji: "${subject}"`);
  if (hasEmoji(html)) problems.push('html has an emoji');
  if (hasEmoji(text)) problems.push('text has an emoji');
  const seen = visibleHtml(html).match(new RegExp(`.{0,30}(${PRODUCT_NAME.source}).{0,30}`, 'i'));
  if (seen) problems.push(`html names the product: "${seen[0]}"`);
  const textHit = text.replace(/https?:\/\/\S+/g, '').match(new RegExp(`.{0,30}(${PRODUCT_NAME.source}).{0,30}`, 'i'));
  if (textHit) problems.push(`text names the product: "${textHit[0]}"`);
  if (!/@estorefactory\.com>?$/i.test(from.trim())) problems.push(`From is not an eStore Factory address: ${from}`);
  if (html) {
    if (!html.includes(LOGO_SRC)) problems.push('html has no eStore Factory logo');
    const atts = (msg.attachments ?? []) as Array<{ cid?: string }>;
    if (!atts.some((a) => a.cid === 'esf-logo@estorefactory')) problems.push('logo is not attached inline');
    if (/>by eStore Factory</.test(html)) problems.push('old "by eStore Factory" byline');
    if (/#E8A020|#E8A33D|#0F3D3E|Georgia/i.test(html)) problems.push('old Bid Bison colours / serif');
  }
  return problems;
}

function writePreview(msg: nodemailer.SendMailOptions) {
  if (!OUT_DIR || !msg.html) return;
  const name = `${String(current.n).padStart(2, '0')}-${current.key}${current.seq > 1 ? `-${current.seq}` : ''}.html`;
  writeFileSync(join(OUT_DIR, name), String(msg.html).split(LOGO_SRC).join(pathToFileURL(LOGO_FILE).href));
}

/** Every mailbox in an address field, lower-cased. */
function addressesOf(value: unknown): string[] {
  if (value == null) return [];
  if (typeof value === 'string') {
    return [...value.matchAll(/[^\s<>,;"']+@[^\s<>,;"']+/g)].map((m) => m[0].toLowerCase());
  }
  if (Array.isArray(value)) return value.flatMap(addressesOf);
  if (typeof value === 'object' && 'address' in (value as object)) return addressesOf((value as { address: unknown }).address);
  return [];
}

function rewrite(msg: nodemailer.SendMailOptions): nodemailer.SendMailOptions {
  const out: nodemailer.SendMailOptions = { ...msg };
  out.to = TEST_TO;
  delete out.cc;
  delete out.bcc;
  delete out.envelope;
  current.seq += 1;
  const tag = `[${current.n}/${current.total} ${current.key}${current.seq > 1 ? ` #${current.seq}` : ''}]`;
  out.subject = `${tag} ${msg.subject ?? ''}`;

  // Hard check: nothing but the test address may remain anywhere a recipient can be.
  const left = [...addressesOf(out.to), ...addressesOf(out.cc), ...addressesOf(out.bcc)];
  if (left.length !== 1 || left[0] !== TEST_TO || out.cc || out.bcc || out.envelope) {
    throw new Error(`SAFETY: refusing to send, recipients are not only ${TEST_TO}`);
  }
  return out;
}

const realCreateTransport = nodemailer.createTransport.bind(nodemailer);
(nodemailer as unknown as { createTransport: unknown }).createTransport = (...a: Parameters<typeof nodemailer.createTransport>) => {
  const transport = realCreateTransport(...a);
  const realSend = transport.sendMail.bind(transport) as (m: nodemailer.SendMailOptions) => Promise<nodemailer.SentMessageInfo>;
  (transport as { sendMail: unknown }).sendMail = async (msg: nodemailer.SendMailOptions) => {
    interceptedCount += 1;
    const safe = rewrite(msg);
    const from = typeof safe.from === 'string' ? safe.from : JSON.stringify(safe.from);
    const base = { from, subject: String(safe.subject ?? '') };
    // Checked on the message as mail.service built it (subject before the [n/N] tag).
    const problems = auditMessage(msg);
    writePreview(msg);
    if (problems.length) {
      currentOutcomes.push({ ok: false, ...base, error: `CHECK: ${problems.join('; ')}` });
      return { messageId: 'not-sent-check-failed', response: 'check failed' } as nodemailer.SentMessageInfo;
    }
    if (DRY || forceDry) {
      currentOutcomes.push({ ok: true, ...base, response: 'dry run, not sent' });
      return { messageId: 'dry-run', response: 'dry run' } as nodemailer.SentMessageInfo;
    }
    try {
      const info = await realSend(safe);
      const got = [...addressesOf(info.accepted), ...addressesOf(info.rejected), ...addressesOf(info.envelope?.to)];
      if (got.some((x) => x !== TEST_TO)) throw new Error(`SAFETY: SMTP envelope had another recipient (${got.length} entries)`);
      currentOutcomes.push({ ok: true, ...base, response: scrub(String(info.response ?? '')).slice(0, 80) });
      return info;
    } catch (err) {
      currentOutcomes.push({ ok: false, ...base, error: scrub(err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 160) });
      throw err;
    }
  };
  return transport;
};

// mail.service is imported only now, after the wrapper is in place.
const mail = await import('../src/services/mail.service.js');
const emailLog = await import('../src/services/email-log.service.js');
const driveArchive = await import('../src/services/drive-archive.service.js');
const templates = await import('../src/services/email-template.service.js');
const flows = await import('../src/config/lifecycle-flows.js');

// No DB writes: the Email Logs row and the Google Drive copy are switched off.
(emailLog.emailLogService as { record: unknown }).record = async () => undefined;
(driveArchive.driveArchive as { isArchived: unknown }).isArchived = () => false;

// ─── Sample data ──────────────────────────────────────────────────────────────

const NAME = 'Ayan Test';
const UID = 7;
const pdf = Buffer.from(
  '%PDF-1.1\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj\n2 0 obj<</Type/Pages/Kids[3 0 R]/Count 1>>endobj\n' +
  '3 0 obj<</Type/Page/Parent 2 0 R/MediaBox[0 0 200 100]>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n',
);

const analysis = {
  salesChange: 12.4, salesDirection: 'up', acos: 24.1, acosDirection: 'improved', acosChange: -3.2, roas: 4.15,
  nextSteps: ['Raise budgets on the top 3 campaigns.', 'Review the 5 keywords with no sales.'],
  dateRange: '10 Nov - 16 Nov 2026', attributedSales: 8420.5, cost: 2030.25, cpc: 0.84, clicks: 2417, orderedProductSales: 15210.9,
  currencySymbol: '$', currencyCode: 'USD', marketplaceName: 'Amazon.com', salesChannel: 'Amazon.com',
} as never;

const digest = {
  marketplace_name: 'Amazon.com', currency: '$', week_start: '2026-11-09', week_end: '2026-11-15',
  bid_changes: 120, bids_raised: 45, bids_lowered: 75, campaigns_touched: 18, strategies_running: 3,
  keywords_added: 22, keywords_negated: 14, wasted_spend_blocked: 310.4,
  blocked_terms: [{ term: 'free sample kit', spend: 42.1, clicks: 31 }, { term: 'cheap knockoff', spend: 18.9, clicks: 12 }],
  products_paused: 2, products_resumed: 1,
  harvest_campaigns: [{ name: 'Harvest - Exact - Kitchen', budget: 20, keywords: 9 }],
  sales_growth: { this_week: 5400, last_week: 4800, pct: 12.5 }, acos: { this_week: 22.1, last_week: 25.4 },
} as never;

const riskBase = {
  name: NAME, email: TEST_TO, userId: UID, phone: '+91 90000 00000', joinedAt: 1_788_000_000, plan: 'Growth',
  price: 'USD 79.00 / month', stripeStatus: 'past_due', amazonConnected: true,
};

// ─── The email list ───────────────────────────────────────────────────────────

interface Item { key: string; run: () => Promise<unknown>; skipped?: string }
const items: Item[] = [];
const add = (key: string, run: () => Promise<unknown>) => items.push({ key, run });
/** An email Bid Bison no longer sends (eStore Factory does); listed so the table shows it. */
const skipped = (key: string, why: string) => items.push({ key, run: async () => undefined, skipped: why });

// Sign-in / account emails: sent by eStore Factory now (mail.service AUTH_EMAILS_HANDLED_BY_ESF).
skipped('otp_signup', 'handled by eStore Factory (auth.service signup)');
skipped('otp_resend', 'handled by eStore Factory (auth.service sendOtp)');
skipped('otp_reminder', 'handled by eStore Factory (sendOtpReminderEmail returns early)');
// Forgot password: a seller linked to eStore Factory gets no code; staff, agency clients and unlinked accounts still do.
add('password_reset_otp', () => mail.sendOtpEmail(TEST_TO, '482913'));

// To users
// The admin "client invitation" still uses the OTP mail to deliver its link.
add('client_invitation_otp_mail', () => mail.sendOtpEmail(TEST_TO, 'https://members.bidbison.com/callback-ads?token=sample'));
add('welcome', () => mail.sendWelcomeEmail(TEST_TO, NAME));
add('welcome_connected', () => mail.sendWelcomeConnectedEmail(TEST_TO, NAME, UID));
add('welcome_not_connected', () => mail.sendWelcomeNotConnectedEmail(TEST_TO, NAME, UID));
for (const n of [1, 2, 3] as const) add(`follow_up_${n}`, () => mail.sendFollowUpEmail(TEST_TO, NAME, n, UID));
add('connect_nudge', () => mail.sendConnectNudgeEmail(TEST_TO, NAME, UID));
add('trust_objection_clicked', () => mail.sendTrustObjectionEmail(TEST_TO, NAME, UID, 'clicked_sample'));
add('trust_objection_no_click', () => mail.sendTrustObjectionEmail(TEST_TO, NAME, UID, 'no_click'));
add('live_call_offer', () => mail.sendLiveCallOfferEmail(TEST_TO, NAME, UID));
add('final_nudge', () => mail.sendFinalNudgeEmail(TEST_TO, NAME, UID));
add('connected_insight', () => mail.sendConnectedInsightEmail(TEST_TO, NAME, UID, { headline: '14 keywords spent $212 with no sales', detail: 'Pausing them would have saved about $212 last month.' }));
add('inactive_login', () => mail.sendInactiveLoginEmail(TEST_TO, NAME, UID));
add('trial_ending', () => mail.sendTrialEndingEmail(TEST_TO, NAME, 3, false, { checks: 12, keywordsManaged: 340, currency: '$', savedAmount: 480, savedTerms: 22, foundKeywords: 9, successRate: 71 }));
add('ai_first_check', () => mail.sendAiFirstCheckEmail(TEST_TO, NAME, { seen: 1200, left_alone: 900, adjusted: 180, measuring: 120 }, UID));
add('data_arrived', () => mail.sendDataArrivedEmail(TEST_TO, NAME, { spend: 4210.5, sales: 18400.2, acos: 22.9, roas: 4.37, clicks: 5120, impressions: 402000, enabledCampaigns: 31 }, UID, true));
add('reconnect_required', () => mail.sendReconnectRequiredEmail(TEST_TO, NAME, UID));
add('weekly_performance', () => mail.sendWeeklyPerformanceEmail(TEST_TO, NAME, { spend: 2030.25, sales: 8420.5, impressions: 184000, clicks: 2417 }, UID));
add('weekly_report_pdf', () => mail.sendWeeklyReportEmail(TEST_TO, NAME, pdf, analysis, UID, 'Sample Brand'));
add('recommendation_alert', () => mail.sendRecommendationAlertEmail(TEST_TO, NAME, [
  { alertType: 'high_acos', label: 'Campaigns with high ACoS', previousCount: 0, currentCount: 4 },
  { alertType: 'zero_sales', label: 'Keywords with spend and no sales', previousCount: 3, currentCount: 6 },
], UID));
add('alert', () => mail.sendAlertEmail(TEST_TO, NAME, 'budget', 'Campaign "Kitchen - Auto" ran out of budget at 11:40.', UID));
add('autopilot_notice', () => mail.sendAutopilotNoticeEmail(TEST_TO, NAME, {
  logAs: 'Autopilot notice (test)', subject: 'Autopilot paused your campaign', heading: 'Autopilot paused a campaign',
  paragraphs: ['Autopilot paused "Kitchen - Auto" because it spent $120 with no sales.', 'You can switch it back on any time.'],
}, UID));
add('integration_complete', () => mail.sendIntegrationCompleteEmail(TEST_TO, NAME, UID, { reports: 214, fromDate: '2026-01-01', toDate: '2026-11-15', marketplaces: 2 }));
add('ai_weekly_summary', () => mail.sendAiWeeklySummaryEmail(TEST_TO, NAME, digest, UID));
add('account_manager_invite', () => mail.sendAccountManagerInviteEmail({ to: TEST_TO, name: NAME, inviterName: '', link: 'https://members.bidbison.com/accept-invite?token=sample', expiresInDays: 7 }));
add('support_request', () => mail.sendSupportEmail(TEST_TO, 'Sample support question', 'This is a sample support message.\nSecond line.'));

// To the team (NOTIFY_EMAILS is the test address)
add('team_new_user', () => mail.sendNewUserNotification(NAME, TEST_TO, '+91 90000 00000'));
add('team_account_connected', () => mail.sendAccountConnectedNotification(NAME, TEST_TO, 'SP-API', 'Amazon.com', { brand: 'Sample Brand', sellerType: 'seller' }));
add('team_access_revoked', () => mail.sendAccessRevokedNotification(NAME, TEST_TO, 'Advertising API', 'ATVPDKIKX0DER'));
add('team_subscription_cancelled', () => mail.sendSubscriptionCancelledNotification({
  name: NAME, email: TEST_TO, userId: UID, plan: 'Growth', reason: 'Too expensive', wasTrialing: false, immediate: false,
  accessEndsAt: '15 December 2026', price: 'USD 79.00 / month',
}));
add('team_subscription_paused', () => mail.sendSubscriptionPausedNotification({
  name: NAME, email: TEST_TO, userId: UID, plan: 'Growth', durationDays: 30, resumesAt: 1_800_000_000, reason: 'Too expensive', pauseNumber: 1,
}));
add('team_next_step', () => mail.sendNextStepAdminNotification(TEST_TO, NAME, TEST_TO, 'Sample note: please call me back.'));
add('team_card_not_connected', () => mail.sendCardNotConnectedNotification({
  name: NAME, email: TEST_TO, userId: UID, phone: '+91 90000 00000', joinedAt: 1_788_000_000, daysSinceSignup: 2, stripeStatus: 'trialing', amazonConnected: true,
}));
add('team_card_connected', () => mail.sendCardConnectedNotification({ name: NAME, email: TEST_TO, userId: UID, card: 'Visa ending 4242', via: 'new_subscription', resumed: false }));
add('team_ops_digest', () => {
  const acct = { userId: UID, name: NAME, email: TEST_TO, phone: '+91 90000 00000', accountType: 'Seller', joinedAt: 1_788_000_000, daysSinceSignup: 3, stripeStatus: 'trialing', amazonConnected: false, cardOnFile: false };
  return mail.sendOpsDailyDigest({ lookbackDays: 30, reviewed: 12, noAmazon: [acct], noCard: [acct, { ...acct, userId: 8, name: 'Second Test' }], omittedNoAmazon: 0, omittedNoCard: 0 });
});
add('team_ai_progress_report', () => mail.sendAiProgressReport({
  from: '2026-11-09', to: '2026-11-15', pdf,
  totals: { accounts: 3, failed: 0, changes: 40, raised: 10, lowered: 30, worked: 12, flat: 5, worse: 2, hurt: ['Sample (USA): raising bids hurt against the comparison group'],
    judged: { lowered: { worked: 7, flat: 2, worse: 3 }, raised: { worked: 0, flat: 0, worse: 0 } } },
  engineChanges: ['2026-11-12: Cautious cuts'],
}));
add('team_account_at_risk_no_card', () => mail.sendAccountAtRiskNotification({ ...riskBase, kind: 'trial_ended_no_card', stripeStatus: 'trialing' }));
add('team_account_at_risk_payment_failed', () => mail.sendAccountAtRiskNotification({
  ...riskBase, kind: 'payment_failed', amountDue: 'USD 79.00', attemptCount: 2, nextAttemptAt: 1_800_000_000, invoiceUrl: 'https://invoice.stripe.com/i/sample',
}));

// Lifecycle flow emails (backend/email-templates), rendered like the sweep does, with sample merge fields.
const TEMPLATES_DIR = fileURLToPath(new URL('../email-templates/', import.meta.url));
const walk = (d: string): string[] => readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
const allFiles = walk(TEMPLATES_DIR).map((f) => f.slice(TEMPLATES_DIR.length).replace(/\\/g, '/')).filter((f) => f.endsWith('.html'));

/** Sample value for one {{field}}: links are real-shaped links, money/percent look like money/percent. */
function sampleField(name: string, sourceKey: string): string {
  switch (name) {
    case 'first_name': return 'Ayan';
    case 'company_address': return 'eStore Factory, 1 Sample Street, Sample City';
    case 'unsubscribe_url': return mail.unsubscribeUrl(UID);
    case 'email_prefs_url': return mail.emailPreferencesUrl(UID);
    case 'dashboard_url': return mail.trackUrl(UID, 'dashboard', sourceKey);
    case 'activate_url': return mail.trackUrl(UID, 'activate', sourceKey);
    case 'connect_url': return mail.trackUrl(UID, 'connect', sourceKey);
    case 'cancel_date': case 'expiry_date': case 'offer_expiry': return '20 December 2026';
    case 'week_start': return '9 Nov';
    case 'week_end': return '15 Nov';
    case 'worst_keyword': return 'free sample kit';
    case 'case_seller_type': return 'private-label seller';
    case 'case_category': return 'Kitchen';
    case 'cancel_reason': return 'Too expensive';
    case 'retention_offer': return 'two months at half price';
    case 'case_quote': return 'It paid for itself in the first month.';
    case 'tip_title': return 'Use the Rule Book';
    case 'tip_body': return 'Pick a preset in Rules and let eStore Factory manage the rest.';
    case 'week_explanation': return 'Two campaigns had a higher cost per click this week.';
    case 'watch_title': return 'Kitchen - Auto';
    case 'watch_detail': return 'ACoS is 61% against a 30% target.';
    case 'story_title': return 'How one seller cut wasted spend';
    case 'story_body': return 'A sample customer story for the test email.';
    case 'reason_reply': return 'Just reply to this email and tell us.';
  }
  if (name.endsWith('_url')) return `https://members.bidbison.com/sample/${name.replace(/_url$/, '')}`;
  if (/(^|_)(pct|acos|rate|change)(_|$)/.test(name) || name.startsWith('acos')) return '23.4%';
  if (/spend|saved|loss|waste|savings|price|total|sales|saving|yearly|monthly/.test(name)) return '$1,234';
  if (/hours/.test(name)) return '18';
  return '42';
}

function renderFile(file: string, sourceKey: string, prep?: (html: string) => string) {
  const t = templates.loadTemplate(file);
  const tpl = prep ? { ...t, html: prep(t.html) } : t;
  const used = new Set([...templates.placeholdersIn(tpl.html.replace(/<!--[\s\S]*?-->/g, '')), ...templates.placeholdersIn(tpl.subject)]);
  const fields = Object.fromEntries([...used].map((n) => [n, sampleField(n, sourceKey)]));
  const r = templates.renderTemplate(tpl, fields);
  if (!r.ok) throw new Error(`template ${file} missing fields: ${r.missing.join(', ')}`);
  return r;
}

// Same sender rule as lifecycle-sweep.service senderFor(): the founder notes are "Jimi from eStore Factory".
const fromNameFor = (sender: string): string => (sender === 'jimi' ? 'Jimi from eStore Factory' : 'eStore Factory');
const sendRendered = (key: string, sender: string, marketing: boolean, r: { subject: string; html: string }) =>
  mail.sendLifecycleEmail({
    to: TEST_TO, subject: r.subject, html: r.html, fromName: fromNameFor(sender), emailKey: key,
    listUnsubUrl: marketing ? mail.unsubscribeUrl(UID) : undefined,
  });

const referenced = new Set<string>();
for (const flow of Object.values(flows.LIFECYCLE_FLOWS)) {
  for (const e of flow.emails) {
    referenced.add(e.file);
    add(e.key, () => sendRendered(e.key, e.sender, e.category === 'marketing', renderFile(e.file, e.key)));
  }
}
const W = flows.WEEKLY_REPORT;
referenced.add(W.goodWeek); referenced.add(W.toughWeek);
for (const slot of [1, 2, 3, 4, 5] as const) {
  referenced.add(W.slots[slot]);
  const file = slot === 2 ? W.toughWeek : W.goodWeek;
  const key = `${W.key}_slot${slot}`;
  add(key, () => sendRendered(key, 'team', true, renderFile(file, key, (html) => templates.replaceBlock(html, 'ROTATING SLOT', templates.loadFragment(W.slots[slot])))));
}
// Template files no flow points at (kept in the folder, e.g. alternative copy).
for (const file of allFiles.filter((f) => !referenced.has(f))) {
  const key = `extra_${file.replace(/\.html$/, '').replace(/[^a-z0-9]+/gi, '_')}`;
  add(key, () => sendRendered(key, 'team', true, renderFile(file, key)));
}

// ─── Run ──────────────────────────────────────────────────────────────────────

const selected = ONLY.length ? items.filter((i) => ONLY.some((p) => i.key.startsWith(p))) : items;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

interface Row { n: number; key: string; status: string; mails: number; from: string; note: string }

async function runAll(): Promise<Row[]> {
  const rows: Row[] = [];
  for (const [i, item] of selected.entries()) {
    current = { n: i + 1, total: selected.length, key: item.key, seq: 0 };
    currentOutcomes = [];
    if (item.skipped) {
      rows.push({ n: i + 1, key: item.key, status: 'SKIPPED', mails: 0, from: '', note: item.skipped });
      console.log(`${String(i + 1).padStart(2)}/${selected.length} ${item.key.padEnd(40)} SKIPPED  ${item.skipped}`);
      continue;
    }
    let thrown: string | null = null;
    try {
      await item.run();
    } catch (err) {
      thrown = scrub(err instanceof Error ? err.message : String(err)).replace(/\s+/g, ' ').slice(0, 160);
      if (thrown.startsWith('SAFETY')) throw err;
    }
    const failed = currentOutcomes.filter((o) => !o.ok);
    const froms = [...new Set(currentOutcomes.map((o) => o.from))].join(' | ');
    let status: string;
    let note = '';
    if (thrown && currentOutcomes.length === 0) { status = 'FAILED'; note = thrown; }
    else if (failed.length) { status = 'FAILED'; note = failed[0]!.error ?? ''; }
    else if (currentOutcomes.length === 0) { status = 'NOT TRIGGERED'; note = 'the function sent nothing'; }
    else { status = DRY ? 'rendered' : 'sent'; note = thrown ?? currentOutcomes[0]!.response ?? ''; }
    rows.push({ n: i + 1, key: item.key, status, mails: currentOutcomes.length, from: froms, note });
    console.log(`${String(i + 1).padStart(2)}/${selected.length} ${item.key.padEnd(40)} ${status}${note ? '  ' + note : ''}`);
    if (!DRY && i < selected.length - 1) await sleep(DELAY_MS);
  }
  return rows;
}

console.log(`Mode: ${DRY ? 'DRY (nothing is sent)' : 'SEND'}   recipient: ${TEST_TO}   emails: ${selected.length}\n`);

// Probe: prove mail.service really goes through the wrapper. One OTP mail is built with the
// wrapper forced dry, so nothing leaves the machine; if it was not intercepted, stop here.
{
  forceDry = true;
  current = { n: 0, total: 0, key: 'probe', seq: 0 };
  currentOutcomes = [];
  await mail.sendOtpEmail(TEST_TO, '000000');
  forceDry = false;
  if (interceptedCount !== 1 || currentOutcomes.length !== 1) {
    console.error('SAFETY: mail.service did not go through the recipient wrapper. Nothing was sent.');
    process.exit(3);
  }
  console.log('Probe ok: mail.service goes through the recipient wrapper.\n');
  interceptedCount = 0;
}

const rows = await runAll();

console.log('\n' + '='.repeat(100));
console.table(rows.map((r) => ({ '#': r.n, key: r.key, status: r.status, mails: r.mails, from: r.from, note: r.note.slice(0, 70) })));
const counts = rows.reduce<Record<string, number>>((m, r) => ((m[r.status] = (m[r.status] ?? 0) + 1), m), {});
console.log('Totals:', counts, ' messages through the wrapper:', interceptedCount);
console.log('From headers used:', [...new Set(rows.flatMap((r) => r.from.split(' | ')).filter(Boolean))]);
process.exit(rows.some((r) => r.status === 'FAILED' || r.status === 'NOT TRIGGERED') ? 2 : 0);
