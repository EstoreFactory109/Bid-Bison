import type { Request, Response } from 'express';
import { verifyUnsubscribeToken } from '../utils/unsubscribe-token.util.js';
import { userRepository } from '../repositories/user.repository.js';
import { escapeHtml } from '../utils/html.util.js';
import { appBaseUrl } from '../services/mail.service.js';
import { logger } from '../utils/logger.js';

function unsubscribePage(title: string, message: string, success: boolean): string {
  const icon = success ? '&#10003;' : '&#10007;';
  const iconColor = success ? '#16A34A' : '#DC2626';
  const iconBg    = success ? '#DCFCE7' : '#FEE2E2';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>${title}, Bid Bison</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;padding:40px 20px;background:#F1F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
    .card{max-width:480px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08);}
    .hdr{background:#0F1923;padding:28px 40px;text-align:center;}
    .brand{font-family:Georgia,serif;font-size:26px;font-weight:700;color:#E8A020;letter-spacing:-0.5px;}
    .sub{margin-top:4px;font-size:11px;color:#94A3B8;letter-spacing:1px;text-transform:uppercase;}
    .body{padding:44px 40px;text-align:center;}
    .icon{width:64px;height:64px;border-radius:50%;background:${iconBg};display:flex;align-items:center;justify-content:center;margin:0 auto 20px;font-size:28px;color:${iconColor};}
    h1{margin:0 0 12px;font-size:22px;font-weight:700;color:#0F1923;}
    p{margin:0;font-size:14px;color:#64748B;line-height:1.7;}
    .ftr{padding:16px 40px;text-align:center;font-size:11px;color:#CBD5E1;border-top:1px solid #F1F4F8;}
  </style>
</head>
<body>
  <div class="card">
    <div class="hdr">
      <div class="brand">Bid Bison</div>
      <div class="sub">Amazon Advertising Intelligence</div>
    </div>
    <div class="body">
      <div class="icon">${icon}</div>
      <h1>${title}</h1>
      <p>${message}</p>
    </div>
    <div class="ftr">&#169; Bid Bison &#183; Amazon Advertising Intelligence</div>
  </div>
</body>
</html>`;
}

/** `?list=weekly` scopes an unsubscribe to the weekly report (its own opt-out). */
function isWeeklyList(req: Request): boolean {
  return req.query['list'] === 'weekly';
}

/**
 * The email-preferences page (the weekly report's "Change how often" link): one
 * row per list, each with a button that flips it. The signed token in the URL is
 * the only credential, exactly as for the unsubscribe link.
 */
function preferencesPage(opts: { email: string; token: string; marketing: boolean; weekly: boolean; notice?: string }): string {
  const action = `?token=${encodeURIComponent(opts.token)}`;
  const row = (list: 'marketing' | 'weekly', title: string, detail: string, on: boolean) => `
      <form method="post" action="${action}" class="row">
        <div><div class="t">${title}</div><div class="d">${detail}</div></div>
        <input type="hidden" name="list" value="${list}">
        <input type="hidden" name="subscribed" value="${on ? '0' : '1'}">
        <button class="${on ? 'off' : 'on'}" type="submit">${on ? 'Turn off' : 'Turn on'}</button>
      </form>`;
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Email preferences, Bid Bison</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;padding:40px 16px;background:#F1F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
    .card{max-width:520px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08);}
    .hdr{background:#0F1923;padding:24px 32px;text-align:center;font-family:Georgia,serif;font-size:24px;font-weight:700;color:#E8A020;}
    .body{padding:28px 32px;}
    h1{margin:0 0 6px;font-size:20px;color:#0F1923;}
    .who{margin:0 0 20px;font-size:13px;color:#64748B;}
    .notice{margin:0 0 16px;padding:10px 14px;border-radius:8px;background:#DCFCE7;color:#166534;font-size:13px;}
    .row{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:16px 0;border-top:1px solid #F1F4F8;margin:0;}
    .t{font-size:15px;font-weight:600;color:#0F1923;}
    .d{margin-top:2px;font-size:13px;color:#64748B;line-height:1.5;}
    button{flex-shrink:0;border:0;border-radius:6px;padding:9px 16px;font-size:13px;font-weight:600;cursor:pointer;}
    .on{background:#E8A020;color:#0F1923;} .off{background:#F1F4F8;color:#0F1923;}
    .ftr{padding:14px 32px;font-size:12px;color:#94A3B8;border-top:1px solid #F1F4F8;}
  </style>
</head>
<body>
  <div class="card">
    <div class="hdr">Bid Bison</div>
    <div class="body">
      <h1>Email preferences</h1>
      <p class="who">${escapeHtml(opts.email)}</p>
      ${opts.notice ? `<p class="notice">${escapeHtml(opts.notice)}</p>` : ''}
      ${row('weekly', 'Weekly performance report', `Every Monday: what BidBison did in your account last week. ${opts.weekly ? 'On' : 'Off'}.`, opts.weekly)}
      ${row('marketing', 'Tips, offers and product news', `Everything else we send. ${opts.marketing ? 'On' : 'Off'}.`, opts.marketing)}
    </div>
    <div class="ftr">Billing, security and account emails are always sent.</div>
  </div>
</body>
</html>`;
}

export const emailPreferenceController = {
  /**
   * RFC 8058 one-click unsubscribe. Every marketing email advertises
   * `List-Unsubscribe-Post: List-Unsubscribe=One-Click`, which tells Gmail and
   * Yahoo to POST to the List-Unsubscribe URL (token in the query, form body
   * `List-Unsubscribe=One-Click`) when the user clicks their own Unsubscribe
   * button. That request comes from the mailbox provider, not a browser, so the
   * answer is a bare status, not a page.
   */
  async oneClickUnsubscribe(req: Request, res: Response): Promise<void> {
    const token = typeof req.query['token'] === 'string' ? req.query['token'] : undefined;
    const userId = token ? verifyUnsubscribeToken(token) : null;
    if (!userId) {
      res.status(400).type('text/plain').send('Invalid unsubscribe link');
      return;
    }

    try {
      if (isWeeklyList(req)) await userRepository.setWeeklyReportSubscribed(userId, 0);
      else await userRepository.setEmailSubscribed(userId, 0);
      res.status(200).type('text/plain').send('Unsubscribed');
    } catch {
      res.status(500).type('text/plain').send('Could not unsubscribe, please try again');
    }
  },

  /**
   * GET /unsubscribe?token=[&list=weekly]: the link in every email footer, opened in a browser.
   * It changes nothing here: the person must be signed in to Bid Bison as that account, which
   * only the web app can tell (the session lives there), so the click is sent to the app's
   * /unsubscribe page, which asks them to sign in first and then calls `confirmUnsubscribe`.
   * Old emails keep working: their links point here too.
   */
  async unsubscribe(req: Request, res: Response): Promise<void> {
    const token = typeof req.query['token'] === 'string' ? req.query['token'] : '';
    const qs = new URLSearchParams({ token });
    if (isWeeklyList(req)) qs.set('list', 'weekly');
    res.redirect(302, `${appBaseUrl()}/unsubscribe?${qs.toString()}`);
  },

  /**
   * POST /email-preferences/unsubscribe { token, list? } (signed in). Unsubscribes only when the
   * signed-in person is the account the link was sent to, never a staff session inside it.
   */
  async confirmUnsubscribe(req: Request, res: Response): Promise<void> {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const token = typeof body['token'] === 'string' ? body['token'] : '';
    const weekly = body['list'] === 'weekly';
    const userId = token ? verifyUnsubscribeToken(token) : null;
    if (!userId) {
      res.status(400).json({ success: false, code: 'INVALID_LINK', message: 'This unsubscribe link is invalid or incomplete. Please use the link from your latest email.' });
      return;
    }
    if (req.impersonated) {
      res.status(403).json({ success: false, code: 'STAFF_SESSION', message: 'Only the account owner can unsubscribe. Sign in with your own account and open the link again.' });
      return;
    }
    if (String(req.user?.id) !== String(userId)) {
      res.status(403).json({ success: false, code: 'OTHER_ACCOUNT', message: 'This link is for a different Bid Bison account. Sign out, then sign in with the account the email was sent to.' });
      return;
    }
    try {
      const user = await userRepository.findById(userId);
      if (!user) {
        res.status(404).json({ success: false, code: 'NOT_FOUND', message: 'Account not found.' });
        return;
      }
      const already = weekly ? user.weekly_report_subscribed === 0 : user.email_subscribed === 0;
      if (!already) {
        if (weekly) await userRepository.setWeeklyReportSubscribed(userId, 0);
        else await userRepository.setEmailSubscribed(userId, 0);
      }
      res.status(200).json({ success: true, data: { email: user.email, list: weekly ? 'weekly' : 'marketing', already } });
    } catch (err) {
      logger.error(`confirmUnsubscribe: failed for user ${userId}`, { error: err instanceof Error ? err.message : String(err) });
      res.status(500).json({ success: false, message: 'We could not unsubscribe you just now. Please try again.' });
    }
  },

  /** GET /email-preferences?token= — show which lists the user gets. */
  async preferences(req: Request, res: Response): Promise<void> {
    await renderPreferences(req, res);
  },

  /** POST /email-preferences?token= — flip one list (form fields: list, subscribed). */
  async updatePreferences(req: Request, res: Response): Promise<void> {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const list = String(body['list'] ?? '');
    const value: 0 | 1 = String(body['subscribed'] ?? '') === '1' ? 1 : 0;
    if (list !== 'weekly' && list !== 'marketing') {
      res.status(400).send(unsubscribePage('Invalid Request', 'That preference could not be changed.', false));
      return;
    }
    await renderPreferences(req, res, async (userId) => {
      if (list === 'weekly') await userRepository.setWeeklyReportSubscribed(userId, value);
      else await userRepository.setEmailSubscribed(userId, value);
      const what = list === 'weekly' ? 'The weekly report' : 'Tips, offers and product news';
      return `${what} turned ${value ? 'on' : 'off'}.`;
    });
  },
};

async function renderPreferences(
  req: Request,
  res: Response,
  change?: (userId: string) => Promise<string>,
): Promise<void> {
  const token = typeof req.query['token'] === 'string' ? req.query['token'] : undefined;
  const userId = token ? verifyUnsubscribeToken(token) : null;
  if (!token || !userId) {
    res.status(400).send(unsubscribePage('Invalid Link', 'This preferences link is invalid. Please contact support if you need help.', false));
    return;
  }
  try {
    const notice = change ? await change(userId) : undefined;
    const user = await userRepository.findById(userId);
    if (!user) {
      res.status(404).send(unsubscribePage('Not Found', 'User account not found.', false));
      return;
    }
    res.status(200).send(preferencesPage({
      email: user.email,
      token,
      marketing: user.email_subscribed !== 0,
      weekly: user.weekly_report_subscribed !== 0,
      notice,
    }));
  } catch {
    res.status(500).send(unsubscribePage('Something Went Wrong', 'We could not process your request. Please try again or contact support.', false));
  }
}
