/**
 * Every Bid Bison email is an eStore Factory email (Dec 2026 decision):
 *  - From "eStore Factory" <no-reply@estorefactory.com> (ESF_FROM_EMAIL), Reply-To support@estorefactory.com (ESF_REPLY_TO)
 *    unless a caller chose another (the support mail to the team replies to the customer);
 *  - the eStore Factory logo in the header, sent as an inline (CID) attachment;
 *  - red and white eStore Factory look, no Bid Bison wordmark / byline / gold / serif;
 *  - the product name (Bid Bison, and the sister products SellerQI / Refunzo) appears
 *    nowhere a reader can see it: subject, visible HTML, plain text (links may still point
 *    at the product's hosts, so href / src values and URLs are left out of the check);
 *  - sign-in / account emails (sign-up code, resend, password reset, verify reminder) are
 *    not sent: eStore Factory sends them.
 */

import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const sendMail = vi.fn();
vi.mock('nodemailer', () => ({
  default: { createTransport: () => ({ sendMail: (...a: unknown[]) => sendMail(...a) }) },
}));

vi.mock('../../services/email-log.service.js', async (orig) => ({
  ...(await orig<typeof import('../../services/email-log.service.js')>()),
  emailLogService: { record: vi.fn().mockResolvedValue(undefined) },
}));

process.env['NOTIFY_EMAILS'] = 'ops@bidbison.com';
// The old product sender: must no longer be used for From.
process.env['SUPPORT_EMAIL'] = 'no-reply@bidbison.com';
delete process.env['ESF_FROM_EMAIL'];
delete process.env['ESF_REPLY_TO'];
process.env['APP_URL'] = 'https://members.bidbison.com/dashboard';

const mail = await import('../../services/mail.service.js');

const NO_REPLY = 'no-reply@estorefactory.com';
const ESF = 'support@estorefactory.com'; // Reply-To and the contact address in emails
const FROM = `"eStore Factory" <${NO_REPLY}>`;
const PRODUCT = /bid ?bison|seller ?qi|refunzo/i;
const LOGO = 'cid:esf-logo@estorefactory';
/** Emoji (literal, or as a decimal / hex HTML entity) and the variation selector: mails stay plain and professional. */
const EMOJI = /[\u{1F000}-\u{1FAFF}\u{2600}-\u{26FF}\u{2705}\u{2728}\u{274C}\u{2B50}\u{FE0F}]/u;
const hasEmoji = (s: string) =>
  EMOJI.test(s) ||
  [...s.matchAll(/&#(?:x([0-9a-f]+)|(\d+));/gi)].some((m) => EMOJI.test(String.fromCodePoint(m[1] ? parseInt(m[1], 16) : Number(m[2]))));

/** What a reader sees of an HTML email: no head, comments, or href / src values. */
const visible = (html: string) =>
  html.replace(/<head[\s\S]*?<\/head>/gi, '').replace(/<!--[\s\S]*?-->/g, '').replace(/\s(href|src)="[^"]*"/gi, '');

interface Sent { from: string; replyTo?: string; subject: string; html?: string; text?: string; attachments?: Array<{ cid?: string; contentDisposition?: string }> }
const sent = () => sendMail.mock.calls.map((c) => c[0] as Sent);

function expectEsfMail(m: Sent, label: string) {
  expect(m.from, label).toBe(FROM);
  expect(m.subject, label).not.toMatch(PRODUCT);
  expect(hasEmoji(m.subject), `${label} subject has an emoji`).toBe(false);
  expect(hasEmoji(m.text ?? ''), `${label} text has an emoji`).toBe(false);
  expect(hasEmoji(m.html ?? ''), `${label} html has an emoji`).toBe(false);
  expect((m.text ?? '').replace(/https?:\/\/\S+/g, ''), `${label} text`).not.toMatch(PRODUCT);
  if (m.html) {
    expect(visible(m.html), `${label} html`).not.toMatch(PRODUCT);
    expect(m.html, label).toContain(LOGO);
    expect(m.attachments?.some((a) => a.cid === 'esf-logo@estorefactory' && a.contentDisposition === 'inline'), label).toBe(true);
    expect(m.html, label).not.toMatch(/>by eStore Factory</);
    expect(m.html, label).not.toMatch(/#E8A020|#E8A33D|#0F3D3E|Georgia/i);
  }
}

beforeEach(() => {
  sendMail.mockReset();
  sendMail.mockResolvedValue({ messageId: 'msg-1', response: '250 OK' });
});

const NAME = 'Jane Seller';
const TO = 'jane@example.com';

/** One call per email mail.service sends (sign-in emails aside). */
const calls: Array<[string, () => Promise<unknown>]> = [
  ['client invitation (OTP mail)', () => mail.sendOtpEmail(TO, '123456')],
  ['welcome', () => mail.sendWelcomeEmail(TO, NAME)],
  ['welcome connected', () => mail.sendWelcomeConnectedEmail(TO, NAME, 7)],
  ['welcome not connected', () => mail.sendWelcomeNotConnectedEmail(TO, NAME, 7)],
  ['follow up 3', () => mail.sendFollowUpEmail(TO, NAME, 3, 7)],
  ['connect nudge', () => mail.sendConnectNudgeEmail(TO, NAME, 7)],
  ['final nudge', () => mail.sendFinalNudgeEmail(TO, NAME, 7)],
  ['inactive login', () => mail.sendInactiveLoginEmail(TO, NAME, 7)],
  ['trial ending', () => mail.sendTrialEndingEmail(TO, NAME, 3, false, { checks: 12, keywordsManaged: 340, currency: '$', savedAmount: 480, savedTerms: 22, foundKeywords: 9, successRate: 71 })],
  ['reconnect', () => mail.sendReconnectRequiredEmail(TO, NAME, 7)],
  ['weekly performance', () => mail.sendWeeklyPerformanceEmail(TO, NAME, { spend: 2030.25, sales: 8420.5, impressions: 184000, clicks: 2417 }, 7)],
  ['alert', () => mail.sendAlertEmail(TO, NAME, 'budget', 'Campaign ran out of budget.', 7)],
  ['integration complete', () => mail.sendIntegrationCompleteEmail(TO, NAME, 7, { reports: 214, fromDate: '2026-01-01', toDate: '2026-11-15', marketplaces: 2 })],
  ['account manager invite', () => mail.sendAccountManagerInviteEmail({ to: 'am@example.com', name: 'Sam Manager', inviterName: '', link: 'https://x.test/invite', expiresInDays: 7 })],
  ['support', () => mail.sendSupportEmail(TO, 'Help', 'It broke')],
  ['team new user', () => mail.sendNewUserNotification(NAME, TO, '+1 555')],
  ['team account connected', () => mail.sendAccountConnectedNotification(NAME, TO, 'SP-API', 'US')],
  ['team access revoked', () => mail.sendAccessRevokedNotification(NAME, TO, 'Advertising API', 'ATVPDKIKX0DER')],
  ['team paused', () => mail.sendSubscriptionPausedNotification({
    name: NAME, email: TO, userId: 7, plan: 'Growth', durationDays: 30, resumesAt: 1_800_000_000, reason: null, pauseNumber: 1,
  })],
  ['team cancelled', () => mail.sendSubscriptionCancelledNotification({
    name: NAME, email: TO, userId: 7, plan: 'Growth', reason: 'Too expensive', wasTrialing: false, immediate: false, accessEndsAt: '15 December 2026', price: 'USD 79.00 / month',
  })],
  ['team no card', () => mail.sendCardNotConnectedNotification({
    name: NAME, email: TO, userId: 7, phone: 'Not provided', joinedAt: null, daysSinceSignup: 2, stripeStatus: null, amazonConnected: null,
  })],
  ['lifecycle', () => mail.sendLifecycleEmail({ to: TO, subject: 'Audit', html: `<img src="${LOGO}"><p>x</p>`, fromName: 'eStore Factory', emailKey: 'flow2_email01' })],
];

describe('sender', () => {
  it('From is eStore Factory on no-reply@estorefactory.com, whatever SUPPORT_EMAIL says', () => {
    expect(mail.FROM_NAME).toBe('eStore Factory');
    expect(mail.ESF_FROM_EMAIL).toBe(NO_REPLY);
    expect(mail.ESF_REPLY_TO).toBe(ESF);
    expect(mail.fromAddress()).toBe(FROM);
    expect(mail.fromAddress('Jimi from eStore Factory')).toBe(`"Jimi from eStore Factory" <${NO_REPLY}>`);
    // A display name can never break out of the quotes.
    expect(mail.fromAddress('A" <evil@x.com>\r\nBcc: z')).toBe(`"A <evil@x.com>Bcc: z" <${NO_REPLY}>`);
  });

  it('every send in mail.service.ts takes its From from fromAddress()', () => {
    const src = readFileSync(fileURLToPath(new URL('../../services/mail.service.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/"Bid ?Bison( Support)?"\s*</);
    expect(src).not.toMatch(/process\.env\['SUPPORT_EMAIL'\]/);
    const froms = [...src.matchAll(/^\s*from:\s*(.+?),?\s*$/gm)].map((m) => m[1]!);
    const sends = froms.filter((f) => !f.startsWith('string'));
    expect(sends.length).toBeGreaterThan(30);
    for (const f of sends) expect(f, f).toMatch(/^fromAddress\(.*\)$/);
  });

  it('Reply-To is the eStore Factory inbox, except the team copy of a support mail (the customer)', async () => {
    await mail.sendSupportEmail(TO, 'Help', 'It broke');
    expect(sendMail).toHaveBeenCalledTimes(2);
    const replyTos = sent().map((m) => m.replyTo);
    expect(replyTos).toContain(TO);
    expect(replyTos).toContain(ESF);
    sendMail.mockClear();
    await mail.sendWelcomeEmail(TO, NAME);
    expect(sent()[0]!.replyTo).toBe(ESF);
  });
});

describe('every email reads as an eStore Factory email', () => {
  it.each(calls)('%s', async (label, run) => {
    await run();
    expect(sendMail, label).toHaveBeenCalled();
    for (const m of sent()) expectEsfMail(m, label);
  });

  it('the welcome email: logo header, "© eStore Factory" footer, eStore Factory support address', async () => {
    await mail.sendWelcomeEmail(TO, NAME);
    const m = sent()[0]!;
    expect(m.subject).toBe('Welcome to eStore Factory, Jane!');
    expect(m.html).toContain(mail.esfLogoImg({ center: true }));
    expect(m.html).toContain('&#169; eStore Factory');
    expect(m.html).toContain(`mailto:${ESF}`);
    expect(m.html).toContain('border-top:4px solid #B3261E');
    expect(m.html).toContain('background-color:#B3261E;color:#FFFFFF'); // the red button
  });

  it('the logo is attached once, inline, and only when the HTML shows it', async () => {
    await mail.sendLifecycleEmail({ to: TO, subject: 'S', html: '<p>no logo here</p>', fromName: 'eStore Factory', emailKey: 'k' });
    expect(sent()[0]!.attachments ?? []).toEqual([]);
    sendMail.mockClear();
    await mail.sendWelcomeEmail(TO, NAME);
    const atts = sent()[0]!.attachments!;
    expect(atts.filter((a) => a.cid === 'esf-logo@estorefactory')).toHaveLength(1);
    expect(atts[0]).toMatchObject({ contentType: 'image/png', contentDisposition: 'inline' });
  });

  it('mail.service.ts has no Bid Bison wordmark, byline helper or old palette left', () => {
    const src = readFileSync(fileURLToPath(new URL('../../services/mail.service.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/brandByline|Georgia|#E8A020|#0F1923/);
    expect(src).not.toMatch(/>Bid ?Bison</);
  });
});

describe('sign-in / account emails are sent by Bid Bison, as eStore Factory', () => {
  it('the switch is off, so a direct sign-up gets its mails', () => {
    expect(mail.AUTH_EMAILS_HANDLED_BY_ESF).toBe(false);
  });

  it('the sign-up code and the verify-your-email reminder go out from eStore Factory', async () => {
    await mail.sendOtpEmail(TO, '482913');
    await mail.sendOtpReminderEmail(TO, NAME, 7);
    expect(sendMail).toHaveBeenCalledTimes(2);
    expectEsfMail(sent()[0]!, 'sign-up code');
    expectEsfMail(sent()[1]!, 'otp reminder');
    expect(sent()[0]!.text).toContain('482913');
  });
});

describe('lifecycle HTML templates (backend/email-templates)', () => {
  const dir = fileURLToPath(new URL('../../../email-templates/', import.meta.url));
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const files = walk(dir).filter((f) => f.endsWith('.html'));
  const subjectOf = (html: string) => html.match(/<!--\s*Subject:\s*([\s\S]*?)\s*-->/)?.[1] ?? '';
  const preheaderOf = (html: string) => html.match(/<!--\s*Preheader:\s*([\s\S]*?)\s*-->/)?.[1] ?? '';

  it('finds the templates', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it('every full email shows the eStore Factory logo once; no wordmark, byline, gold or serif', () => {
    for (const f of files) {
      const html = readFileSync(f, 'utf8');
      expect(html, f).not.toMatch(/Bid<span|by eStore Factory<|#E8A33D|#0F3D3E|Georgia/);
      if (f.includes('rotating-slots')) continue;
      expect(html.match(/cid:esf-logo@estorefactory/g)?.length, f).toBe(1);
    }
  });

  it('no product name in subject, preheader or visible text (merge field names aside)', () => {
    for (const f of files) {
      const html = readFileSync(f, 'utf8');
      expect(subjectOf(html), f).not.toMatch(PRODUCT);
      expect(preheaderOf(html), f).not.toMatch(PRODUCT);
      expect(visible(html).replace(/\{\{\s*bidbison_yearly\s*\}\}/g, ''), f).not.toMatch(PRODUCT);
    }
  });

  it('footers say "© eStore Factory", contact is the eStore Factory inbox, Jimi signs for eStore Factory', () => {
    for (const f of files) {
      const html = readFileSync(f, 'utf8');
      if (html.includes('{{unsubscribe_url}}') && !f.includes('rotating-slots')) expect(html, f).toContain('&copy; eStore Factory');
      expect(html, f).not.toContain('support@bidbison.com');
      if (html.includes('Jimi<br>')) expect(html, f).toContain('Founder, eStore Factory');
    }
  });
});
