import type { Request, Response } from 'express';
import { verifyUnsubscribeToken } from '../utils/unsubscribe-token.util.js';
import { userRepository } from '../repositories/user.repository.js';

function unsubscribePage(title: string, message: string, success: boolean): string {
  const icon = success ? '&#10003;' : '&#10007;';
  const iconColor = success ? '#16A34A' : '#DC2626';
  const iconBg    = success ? '#DCFCE7' : '#FEE2E2';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>${title} — Bid Bison</title>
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
      await userRepository.setEmailSubscribed(userId, 0);
      res.status(200).type('text/plain').send('Unsubscribed');
    } catch {
      res.status(500).type('text/plain').send('Could not unsubscribe, please try again');
    }
  },

  async unsubscribe(req: Request, res: Response): Promise<void> {
    const token = typeof req.query['token'] === 'string' ? req.query['token'] : undefined;

    if (!token) {
      res.status(400).send(unsubscribePage('Invalid Link', 'This unsubscribe link is missing or malformed.', false));
      return;
    }

    const userId = verifyUnsubscribeToken(token);
    if (!userId) {
      res.status(400).send(unsubscribePage('Invalid Link', 'This unsubscribe link is invalid. Please contact support if you need help.', false));
      return;
    }

    try {
      const user = await userRepository.findById(userId);
      if (!user) {
        res.status(404).send(unsubscribePage('Not Found', 'User account not found.', false));
        return;
      }

      if (user.email_subscribed === 0) {
        res.status(200).send(unsubscribePage(
          'Already Unsubscribed',
          `${user.email} is already unsubscribed from Bid Bison marketing emails. You will not receive further emails from us.`,
          true,
        ));
        return;
      }

      await userRepository.setEmailSubscribed(userId, 0);

      res.status(200).send(unsubscribePage(
        'Unsubscribed Successfully',
        `${user.email} has been unsubscribed from all Bid Bison marketing emails. You won&rsquo;t hear from us again (except for account security emails like password resets).`,
        true,
      ));
    } catch {
      res.status(500).send(unsubscribePage('Something Went Wrong', 'We could not process your request. Please try again or contact support.', false));
    }
  },
};
