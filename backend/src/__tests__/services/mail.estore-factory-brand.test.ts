/**
 * Every Bid Bison email is sent FROM "eStore Factory", and the Bid Bison wordmark
 * in its header carries a small "by eStore Factory" line directly under it.
 *
 * Only the display name of the sender changes: the address (SUPPORT_EMAIL) and
 * Reply-To are driven by env vars and must stay as they were.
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
process.env['SUPPORT_EMAIL'] = 'no-reply@bidbison.com';
process.env['APP_URL'] = 'https://members.bidbison.com/dashboard';

const mail = await import('../../services/mail.service.js');

const FROM = '"eStore Factory" <no-reply@bidbison.com>';
const BYLINE_RE = />by eStore Factory<\/div>/;

/** The wordmark, with the byline right behind it (inside the same header cell). */
function expectBranded(html: string) {
  expect(html).toMatch(/>Bid Bison(<\/div>|)<div[^>]*>by eStore Factory<\/div>/);
}

beforeEach(() => {
  sendMail.mockReset();
  sendMail.mockResolvedValue({ messageId: 'msg-1', response: '250 OK' });
});

describe('From display name', () => {
  it('fromAddress is eStore Factory on the unchanged address, with an override for the founder notes', () => {
    expect(mail.FROM_NAME).toBe('eStore Factory');
    expect(mail.fromAddress()).toBe(FROM);
    expect(mail.fromAddress('Jimi from eStore Factory')).toBe('"Jimi from eStore Factory" <no-reply@bidbison.com>');
    // A display name can never break out of the quotes.
    expect(mail.fromAddress('A" <evil@x.com>\r\nBcc: z')).toBe('"A <evil@x.com>Bcc: z" <no-reply@bidbison.com>');
  });

  it('every send in mail.service.ts takes its From from fromAddress()', () => {
    const src = readFileSync(fileURLToPath(new URL('../../services/mail.service.ts', import.meta.url)), 'utf8');
    expect(src).not.toMatch(/"Bid ?Bison( Support)?"\s*</);
    const froms = [...src.matchAll(/^\s*from:\s*(.+?),?\s*$/gm)].map((m) => m[1]!);
    const sends = froms.filter((f) => !f.startsWith('string'));
    expect(sends.length).toBeGreaterThan(30);
    for (const f of sends) expect(f, f).toMatch(/^fromAddress\(.*\)$/);
  });

  it('every header wordmark in mail.service.ts is followed by the byline helper', () => {
    const src = readFileSync(fileURLToPath(new URL('../../services/mail.service.ts', import.meta.url)), 'utf8');
    const wordmarks = [...src.matchAll(/font-family:Georgia[^"]*">Bid Bison(<\/div>|<\/td>)?(.{0,20})/g)];
    expect(wordmarks.length).toBeGreaterThanOrEqual(9);
    for (const m of wordmarks) expect(m[0], m[0]).toContain('${brandByline()}');
  });

  it('user and team emails are all sent as eStore Factory', async () => {
    const calls: Array<() => Promise<unknown>> = [
      () => mail.sendOtpEmail('jane@example.com', '123456'),
      () => mail.sendWelcomeEmail('jane@example.com', 'Jane Seller'),
      () => mail.sendSupportEmail('jane@example.com', 'Help', 'It broke'),
      () => mail.sendAccountConnectedNotification('Jane Seller', 'jane@example.com', 'SP-API', 'US'),
      () => mail.sendWelcomeConnectedEmail('jane@example.com', 'Jane Seller', 7),
      () => mail.sendWelcomeNotConnectedEmail('jane@example.com', 'Jane Seller', 7),
      () => mail.sendNewUserNotification('Jane Seller', 'jane@example.com', '+1 555'),
      () => mail.sendSubscriptionPausedNotification({
        name: 'Jane Seller', email: 'jane@example.com', userId: 7, plan: 'Growth', durationDays: 30,
        resumesAt: 1_800_000_000, reason: null, pauseNumber: 1,
      }),
      () => mail.sendCardNotConnectedNotification({
        name: 'Jane Seller', email: 'jane@example.com', userId: 7, phone: 'Not provided', joinedAt: null,
        daysSinceSignup: 2, stripeStatus: null, amazonConnected: null,
      }),
      () => mail.sendAccountManagerInviteEmail({
        to: 'am@example.com', name: 'Sam Manager', inviterName: '', link: 'https://x.test/invite', expiresInDays: 7,
      }),
      () => mail.sendLifecycleEmail({
        to: 'jane@example.com', subject: 'Audit', html: '<p>x</p>', fromName: 'eStore Factory', emailKey: 'flow2_email01',
      }),
    ];
    for (const send of calls) {
      sendMail.mockClear();
      await send();
      expect(sendMail).toHaveBeenCalled();
      for (const [msg] of sendMail.mock.calls) expect((msg as { from: string }).from).toBe(FROM);
    }
  });

  it('the support confirmation and the team copy both come from eStore Factory', async () => {
    await mail.sendSupportEmail('jane@example.com', 'Help', 'It broke');
    expect(sendMail).toHaveBeenCalledTimes(2);
    for (const [msg] of sendMail.mock.calls) expect((msg as { from: string }).from).toBe(FROM);
  });

  it('Reply-To is left as the caller set it', async () => {
    await mail.sendSupportEmail('jane@example.com', 'Help', 'It broke');
    expect((sendMail.mock.calls[0]![0] as { replyTo: string }).replyTo).toBe('jane@example.com');
  });
});

describe('header, footer and sign-off', () => {
  it('brandByline is one small muted line, and takes a colour for a light header', () => {
    const dark = mail.brandByline();
    expect(dark).toMatch(BYLINE_RE);
    expect(dark).toContain('font-size:11px');
    expect(dark).toContain('letter-spacing:1px');
    expect(mail.brandByline('#475569')).toContain('color:#475569');
  });

  it('the welcome email reads "Bid Bison by eStore Factory" in header and footer', async () => {
    await mail.sendWelcomeEmail('jane@example.com', 'Jane Seller');
    const html = String((sendMail.mock.calls[0]![0] as { html: string }).html);
    expectBranded(html);
    expect(html).toContain('&#169; Bid Bison by eStore Factory &#183; Amazon Advertising Intelligence');
    expect(html).not.toContain('&#169; Bid Bison &#183;');
    // The subject keeps the product name.
    expect((sendMail.mock.calls[0]![0] as { subject: string }).subject).toBe('Welcome to Bid Bison, Jane!');
  });

  it('sequence emails and team notifications carry the byline under the wordmark', async () => {
    await mail.sendWelcomeConnectedEmail('jane@example.com', 'Jane Seller', 7);
    expectBranded(String((sendMail.mock.calls[0]![0] as { html: string }).html));
    sendMail.mockClear();
    await mail.sendCardNotConnectedNotification({
      name: 'Jane Seller', email: 'jane@example.com', userId: 7, phone: 'Not provided', joinedAt: null,
      daysSinceSignup: 2, stripeStatus: null, amazonConnected: null,
    });
    expectBranded(String((sendMail.mock.calls[0]![0] as { html: string }).html));
  });

  it('the invite email is signed by the eStore Factory team when no inviter is named', async () => {
    await mail.sendAccountManagerInviteEmail({
      to: 'am@example.com', name: 'Sam Manager', inviterName: '', link: 'https://x.test/invite', expiresInDays: 7,
    });
    const m = sendMail.mock.calls[0]![0] as { html: string; subject: string };
    expect(m.html).toContain('The eStore Factory team has invited you');
    expect(m.html).not.toContain('The Bid Bison team');
    expect(m.subject).toContain('Bid Bison');
  });
});

describe('lifecycle HTML templates (backend/email-templates)', () => {
  const dir = fileURLToPath(new URL('../../../email-templates/', import.meta.url));
  const walk = (d: string): string[] =>
    readdirSync(d).flatMap((f) => (statSync(join(d, f)).isDirectory() ? walk(join(d, f)) : [join(d, f)]));
  const files = walk(dir).filter((f) => f.endsWith('.html'));

  it('finds the templates', () => {
    expect(files.length).toBeGreaterThan(30);
  });

  it('a branded header has the wordmark with the byline directly under it', () => {
    for (const f of files) {
      const html = readFileSync(f, 'utf8');
      if (!html.includes('Swap this text wordmark')) continue;
      expect(html, f).toMatch(/Bid<span[^>]*>Bison<\/span><\/span><div[^>]*>by eStore Factory<\/div><\/td>/);
      expect(html.match(/by eStore Factory<\/div>/g)?.length, f).toBe(1);
    }
  });

  it('footers and sign-offs name eStore Factory, not the product team', () => {
    for (const f of files) {
      const html = readFileSync(f, 'utf8');
      expect(html, f).not.toContain('The BidBison team');
      expect(html, f).not.toContain('From the BidBison team');
      expect(html, f).not.toMatch(/Founder, BidBison<\/span>/);
      expect(html, f).not.toMatch(/(^|\n)BidBison, AI bid automation/);
    }
  });

  it('every email that has a footer line says BidBison by eStore Factory there', () => {
    for (const f of files) {
      const html = readFileSync(f, 'utf8');
      if (html.includes('{{unsubscribe_url}}') && !f.includes('rotating-slots')) {
        expect(html, f).toMatch(/BidBison by eStore Factory/);
      }
    }
  });
});
