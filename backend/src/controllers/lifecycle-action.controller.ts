import type { Request, Response } from 'express';
import { lifecycleCancelService, type ActionResult } from '../services/lifecycle-cancel.service.js';

/**
 * The cancel flow's one-click links (email 01 "Confirm cancellation", email 02's
 * reason links). Public — the signed token is the credential, as the spec asks
 * for "one click, no login wall".
 *
 * WHY A GET THAT SUBMITS ITSELF
 * Mail security scanners (Outlook Safe Links, Gmail's link checks, corporate
 * gateways) open every link in an email the moment it arrives. If the GET did
 * the work, a scanner would confirm every cancellation and click all five reason
 * links — and the first, "too expensive", would win. So the GET only renders a
 * page that POSTs back to itself via script: a person's browser does that
 * instantly (still one click), a scanner that does not run scripts changes
 * nothing, and a visitor without scripts gets a button.
 */

function page(title: string, message: string, opts: { autoSubmit?: string; ok?: boolean } = {}): string {
  const form = opts.autoSubmit
    ? `<form id="go" method="post" action="${opts.autoSubmit}"><noscript><button type="submit">Continue</button></noscript></form>
       <script>document.getElementById('go').submit();</script>`
    : '';
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <meta name="robots" content="noindex">
  <title>${title} — Bid Bison</title>
  <style>
    *{box-sizing:border-box}
    body{margin:0;padding:40px 16px;background:#F1F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;}
    .card{max-width:480px;margin:0 auto;background:#fff;border-radius:12px;overflow:hidden;box-shadow:0 4px 24px rgba(0,0,0,.08);}
    .hdr{background:#0F1923;padding:24px 32px;text-align:center;font-family:Georgia,serif;font-size:24px;font-weight:700;color:#E8A020;}
    .body{padding:36px 32px;text-align:center;}
    h1{margin:0 0 12px;font-size:21px;color:${opts.ok === false ? '#991B1B' : '#0F1923'};}
    p{margin:0;font-size:14px;color:#64748B;line-height:1.7;}
    button{margin-top:20px;border:0;border-radius:6px;padding:10px 22px;font-size:14px;font-weight:600;background:#E8A020;color:#0F1923;cursor:pointer;}
  </style>
</head>
<body>
  <div class="card">
    <div class="hdr">Bid Bison</div>
    <div class="body"><h1>${title}</h1><p>${message}</p>${form}</div>
  </div>
</body>
</html>`;
}

const tokenOf = (req: Request): string | null =>
  typeof req.query['token'] === 'string' && req.query['token'] ? req.query['token'] : null;

/** Same URL, so the POST carries the same token. */
const selfUrl = (req: Request): string => `?token=${encodeURIComponent(tokenOf(req) ?? '')}`;

function endDate(result: ActionResult): string {
  if (!result.ok || !result.cancelDate) return '';
  const d = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' })
    .format(new Date(result.cancelDate * 1000));
  return ` It ends on ${d}.`;
}

function failure(res: Response, result: ActionResult & { ok: false }): void {
  if (result.reason === 'expired') {
    res.status(410).send(page('This link has expired', 'That cancellation is no longer open — it may have been reactivated or already finished. Nothing was changed.', { ok: false }));
  } else {
    res.status(400).send(page('Invalid link', 'This link is not valid. Please contact support@bidbison.com if you need help.', { ok: false }));
  }
}

export const lifecycleActionController = {
  confirmPage(req: Request, res: Response): void {
    if (!tokenOf(req)) { failure(res, { ok: false, reason: 'invalid' }); return; }
    res.status(200).send(page('Confirming your cancellation…', 'One moment.', { autoSubmit: selfUrl(req) }));
  },

  async confirm(req: Request, res: Response): Promise<void> {
    const token = tokenOf(req);
    const result = token ? await lifecycleCancelService.confirm(token) : { ok: false as const, reason: 'invalid' as const };
    if (!result.ok) { failure(res, result); return; }
    res.status(200).send(page('Your cancellation is confirmed', `You won't be charged again.${endDate(result)} We've sent the details to your inbox.`));
  },

  reasonPage(req: Request, res: Response): void {
    if (!tokenOf(req)) { failure(res, { ok: false, reason: 'invalid' }); return; }
    res.status(200).send(page('Saving your answer…', 'One moment.', { autoSubmit: selfUrl(req) }));
  },

  async reason(req: Request, res: Response): Promise<void> {
    const token = tokenOf(req);
    const result = token ? await lifecycleCancelService.reason(token) : { ok: false as const, reason: 'invalid' as const };
    if (!result.ok) { failure(res, result); return; }
    res.status(200).send(page('Thank you', 'That genuinely helps us decide what to build next.'));
  },
};
