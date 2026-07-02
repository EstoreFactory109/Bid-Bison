import nodemailer from 'nodemailer';

const smtpHost = process.env['SMTP_HOST'] ?? 'email-smtp.us-east-1.amazonaws.com';
const smtpPort = Number(process.env['SMTP_PORT'] ?? '587');
const smtpUser = process.env['SMTP_USER_NAME'];
const smtpPass = process.env['SMTP_PASSWORD'];
const fromEmail = process.env['SUPPORT_EMAIL'] ?? smtpUser ?? 'no-reply@bidbison.com';
const appUrl    = process.env['APP_URL'] ?? 'https://members.bidbison.com/dashboard';

// Comma-separated list of emails that receive new-user notifications
const NOTIFY_EMAILS = (process.env['NOTIFY_EMAILS'] ?? '')
  .split(',')
  .map(e => e.trim())
  .filter(Boolean);

const transporter = nodemailer.createTransport({
  host: smtpHost,
  port: smtpPort,
  secure: smtpPort === 465,
  auth: smtpUser && smtpPass ? { user: smtpUser, pass: smtpPass } : undefined,
});

// ─── OTP email ────────────────────────────────────────────────────────────────

export async function sendOtpEmail(email: string, otp: string): Promise<void> {
  try {
    const info = await transporter.sendMail({
      from: fromEmail,
      to: email,
      subject: 'Your BidBison verification code',
      text: `Your one-time verification code is ${otp}. It expires in 10 minutes.`,
    });
    console.log(`[mail] OTP email accepted by SMTP for ${email} — messageId: ${info.messageId}, response: ${info.response}`);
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
  <title>Welcome to Bid Bison</title>
</head>
<body style="margin:0;padding:0;background-color:#F1F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F1F4F8;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

        <!-- Header -->
        <tr>
          <td style="background-color:#0F1923;padding:32px 40px;border-radius:12px 12px 0 0;text-align:center;">
            <div style="font-family:Georgia,'Times New Roman',serif;font-size:30px;font-weight:bold;color:#E8A020;letter-spacing:-0.5px;">Bid Bison</div>
            <div style="margin-top:6px;font-size:12px;color:#94A3B8;letter-spacing:1px;text-transform:uppercase;">Amazon Advertising Intelligence</div>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="background-color:#FFFFFF;padding:48px 40px;border-radius:0 0 12px 12px;">

            <!-- Checkmark icon -->
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr><td align="center" style="padding-bottom:28px;">
                <table cellpadding="0" cellspacing="0">
                  <tr><td style="width:64px;height:64px;background-color:#E8A020;border-radius:50%;text-align:center;vertical-align:middle;">
                    <svg width="30" height="30" viewBox="0 0 30 30" xmlns="http://www.w3.org/2000/svg" style="display:block;margin:17px auto 0;">
                      <path d="M6 15.5L12 22L24 10" stroke="#0F1923" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/>
                    </svg>
                  </td></tr>
                </table>
              </td></tr>
            </table>

            <h1 style="margin:0 0 10px;font-size:26px;font-weight:700;color:#0F1923;text-align:center;">Welcome, ${firstName}!</h1>
            <p style="margin:0 0 32px;font-size:15px;color:#64748B;text-align:center;line-height:1.7;">Your email is verified. You&#8217;re all set to start maximizing your Amazon advertising performance.</p>

            <hr style="border:none;border-top:1px solid #E8EEF4;margin:0 0 28px;">

            <!-- Feature list -->
            <table width="100%" cellpadding="0" cellspacing="0" style="margin-bottom:36px;">
              <tr>
                <td style="padding:14px 0;border-bottom:1px solid #F1F4F8;">
                  <div style="font-size:14px;font-weight:600;color:#0F1923;margin-bottom:3px;">&#128202; Campaign Analytics</div>
                  <div style="font-size:13px;color:#64748B;line-height:1.5;">Track performance across Sponsored Products, Brands &amp; Display in one place.</div>
                </td>
              </tr>
              <tr>
                <td style="padding:14px 0;border-bottom:1px solid #F1F4F8;">
                  <div style="font-size:14px;font-weight:600;color:#0F1923;margin-bottom:3px;">&#127919; Smart Bid Optimization</div>
                  <div style="font-size:13px;color:#64748B;line-height:1.5;">Automated rules to improve ROAS and eliminate wasted ad spend.</div>
                </td>
              </tr>
              <tr>
                <td style="padding:14px 0;">
                  <div style="font-size:14px;font-weight:600;color:#0F1923;margin-bottom:3px;">&#128200; Daily Synced Data</div>
                  <div style="font-size:13px;color:#64748B;line-height:1.5;">Reports refreshed nightly from the Amazon Advertising API — always up to date.</div>
                </td>
              </tr>
            </table>

            <!-- CTA button -->
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr><td align="center">
                <a href="${appUrl}" style="display:inline-block;background-color:#E8A020;color:#0F1923;text-decoration:none;font-size:15px;font-weight:700;padding:14px 44px;border-radius:8px;letter-spacing:0.2px;">Go to Dashboard &#8594;</a>
              </td></tr>
            </table>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding:24px 40px;text-align:center;">
            <p style="margin:0 0 6px;font-size:12px;color:#94A3B8;line-height:1.6;">
              You received this because you signed up for Bid Bison.<br>
              Questions? Contact us at <a href="mailto:${fromEmail}" style="color:#E8A020;text-decoration:none;">${fromEmail}</a>
            </p>
            <p style="margin:0;font-size:11px;color:#CBD5E1;">&#169; Bid Bison &#183; Amazon Advertising Intelligence</p>
          </td>
        </tr>

      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

function notifyEmailHtml(name: string, userEmail: string, joinedAt: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>New User Joined Bid Bison</title>
</head>
<body style="margin:0;padding:0;background-color:#F1F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F1F4F8;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">

        <!-- Header -->
        <tr>
          <td style="background-color:#0F1923;padding:22px 40px;border-radius:12px 12px 0 0;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-family:Georgia,'Times New Roman',serif;font-size:22px;font-weight:bold;color:#E8A020;">Bid Bison</td>
                <td align="right" style="font-size:11px;color:#475569;text-transform:uppercase;letter-spacing:0.8px;vertical-align:middle;">Admin Notification</td>
              </tr>
            </table>
          </td>
        </tr>

        <!-- Body -->
        <tr>
          <td style="background-color:#FFFFFF;padding:40px;border-radius:0 0 12px 12px;">

            <!-- Badge -->
            <table cellpadding="0" cellspacing="0" style="margin-bottom:22px;">
              <tr><td style="background-color:#FEF3C7;color:#92400E;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
                &#43; New User Joined
              </td></tr>
            </table>

            <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#0F1923;">A new user has joined Bid Bison</h1>
            <p style="margin:0 0 28px;font-size:14px;color:#64748B;line-height:1.6;">The following user successfully verified their email and completed signup.</p>

            <!-- Info card -->
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E2E8F0;border-radius:8px;margin-bottom:32px;overflow:hidden;">
              <tr>
                <td style="padding:18px 24px;border-bottom:1px solid #E2E8F0;background-color:#F8FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Name</div>
                  <div style="font-size:16px;font-weight:600;color:#0F1923;">${name}</div>
                </td>
              </tr>
              <tr>
                <td style="padding:18px 24px;border-bottom:1px solid #E2E8F0;background-color:#FFFFFF;">
                  <div style="font-size:10px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Email</div>
                  <a href="mailto:${userEmail}" style="font-size:16px;color:#E8A020;text-decoration:none;">${userEmail}</a>
                </td>
              </tr>
              <tr>
                <td style="padding:18px 24px;background-color:#F8FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Joined</div>
                  <div style="font-size:16px;color:#0F1923;">${joinedAt}</div>
                </td>
              </tr>
            </table>

          </td>
        </tr>

        <!-- Footer -->
        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#94A3B8;">Automated notification from the Bid Bison admin system.</p>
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
    const info = await transporter.sendMail({
      from: `"Bid Bison" <${fromEmail}>`,
      to: email,
      subject: `Welcome to Bid Bison, ${firstName}!`,
      html: welcomeEmailHtml(name),
    });
    console.log(`[mail] Welcome email sent to ${email} — messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send welcome email to ${email}:`, err);
    throw err;
  }
}

// ─── Support contact (sent to NOTIFY_EMAILS list) ────────────────────────────

export async function sendSupportEmail(fromUserEmail: string, subject: string, message: string): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  const html = `<!DOCTYPE html>
<html lang="en">
<head><meta charset="UTF-8"><title>Support Request — Bid Bison</title></head>
<body style="margin:0;padding:0;background-color:#F1F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F1F4F8;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <tr>
          <td style="background-color:#0F1923;padding:22px 40px;border-radius:12px 12px 0 0;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-family:Georgia,'Times New Roman',serif;font-size:22px;font-weight:bold;color:#E8A020;">Bid Bison</td>
                <td align="right" style="font-size:11px;color:#475569;text-transform:uppercase;letter-spacing:0.8px;vertical-align:middle;">Support Request</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="background-color:#FFFFFF;padding:40px;border-radius:0 0 12px 12px;">
            <table cellpadding="0" cellspacing="0" style="margin-bottom:22px;">
              <tr><td style="background-color:#EFF6FF;color:#1E40AF;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
                &#128172; New Support Message
              </td></tr>
            </table>
            <h1 style="margin:0 0 24px;font-size:20px;font-weight:700;color:#0F1923;">${subject.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</h1>
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E2E8F0;border-radius:8px;margin-bottom:28px;overflow:hidden;">
              <tr>
                <td style="padding:16px 24px;border-bottom:1px solid #E2E8F0;background-color:#F8FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:4px;">From</div>
                  <a href="mailto:${fromUserEmail}" style="font-size:15px;color:#E8A020;text-decoration:none;">${fromUserEmail}</a>
                </td>
              </tr>
              <tr>
                <td style="padding:20px 24px;background-color:#FFFFFF;">
                  <div style="font-size:10px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:10px;">Message</div>
                  <div style="font-size:14px;color:#1E293B;line-height:1.7;white-space:pre-wrap;">${message.replace(/</g, '&lt;').replace(/>/g, '&gt;')}</div>
                </td>
              </tr>
            </table>
            <p style="margin:0;font-size:13px;color:#94A3B8;">Reply directly to <a href="mailto:${fromUserEmail}" style="color:#E8A020;text-decoration:none;">${fromUserEmail}</a> to respond.</p>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#94A3B8;">Automated notification from the Bid Bison support system.</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
  try {
    const info = await transporter.sendMail({
      from:     `"Bid Bison Support" <${fromEmail}>`,
      to:       NOTIFY_EMAILS,
      replyTo:  fromUserEmail,
      subject:  `[Support] ${subject}`,
      html,
    });
    console.log(`[mail] Support email sent to ${NOTIFY_EMAILS.join(', ')} — messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send support email:`, err);
    throw err;
  }
}

function accountConnectedEmailHtml(name: string, userEmail: string, connectedAt: string): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width,initial-scale=1.0">
  <title>Amazon Accounts Connected — Bid Bison</title>
</head>
<body style="margin:0;padding:0;background-color:#F1F4F8;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background-color:#F1F4F8;padding:40px 20px;">
    <tr><td align="center">
      <table cellpadding="0" cellspacing="0" style="max-width:600px;width:100%;">
        <tr>
          <td style="background-color:#0F1923;padding:22px 40px;border-radius:12px 12px 0 0;">
            <table width="100%" cellpadding="0" cellspacing="0">
              <tr>
                <td style="font-family:Georgia,'Times New Roman',serif;font-size:22px;font-weight:bold;color:#E8A020;">Bid Bison</td>
                <td align="right" style="font-size:11px;color:#475569;text-transform:uppercase;letter-spacing:0.8px;vertical-align:middle;">Admin Notification</td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="background-color:#FFFFFF;padding:40px;border-radius:0 0 12px 12px;">
            <table cellpadding="0" cellspacing="0" style="margin-bottom:22px;">
              <tr><td style="background-color:#DCFCE7;color:#166534;font-size:11px;font-weight:700;padding:5px 14px;border-radius:20px;text-transform:uppercase;letter-spacing:0.8px;">
                &#10003; Accounts Connected
              </td></tr>
            </table>
            <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#0F1923;">A user connected their Amazon accounts</h1>
            <p style="margin:0 0 28px;font-size:14px;color:#64748B;line-height:1.6;">Seller Central (SP-API) and Advertising API are both connected for this user.</p>
            <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #E2E8F0;border-radius:8px;margin-bottom:32px;overflow:hidden;">
              <tr>
                <td style="padding:18px 24px;border-bottom:1px solid #E2E8F0;background-color:#F8FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Name</div>
                  <div style="font-size:16px;font-weight:600;color:#0F1923;">${name}</div>
                </td>
              </tr>
              <tr>
                <td style="padding:18px 24px;border-bottom:1px solid #E2E8F0;background-color:#FFFFFF;">
                  <div style="font-size:10px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Email</div>
                  <a href="mailto:${userEmail}" style="font-size:16px;color:#E8A020;text-decoration:none;">${userEmail}</a>
                </td>
              </tr>
              <tr>
                <td style="padding:18px 24px;background-color:#F8FAFB;">
                  <div style="font-size:10px;font-weight:700;color:#94A3B8;text-transform:uppercase;letter-spacing:0.8px;margin-bottom:5px;">Connected</div>
                  <div style="font-size:16px;color:#0F1923;">${connectedAt}</div>
                </td>
              </tr>
            </table>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 40px;text-align:center;">
            <p style="margin:0;font-size:12px;color:#94A3B8;">Automated notification from the Bid Bison admin system.</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;
}

// ─── Account-connected notification (sent to NOTIFY_EMAILS list) ─────────────

export async function sendAccountConnectedNotification(name: string, email: string): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  const connectedAt = new Date().toLocaleString('en-IN', {
    timeZone:  'Asia/Kolkata',
    dateStyle: 'long',
    timeStyle: 'short',
  }) + ' IST';
  try {
    const info = await transporter.sendMail({
      from:    `"Bid Bison" <${fromEmail}>`,
      to:      NOTIFY_EMAILS,
      subject: `Amazon accounts connected — ${name} (${email})`,
      html:    accountConnectedEmailHtml(name, email, connectedAt),
    });
    console.log(`[mail] Account-connected notification sent to ${NOTIFY_EMAILS.join(', ')} — messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send account-connected notification:`, err);
    throw err;
  }
}

// ─── New-user notification (sent to NOTIFY_EMAILS list) ──────────────────────

export async function sendNewUserNotification(name: string, email: string): Promise<void> {
  if (!NOTIFY_EMAILS.length) return;
  const joinedAt = new Date().toLocaleString('en-IN', {
    timeZone:  'Asia/Kolkata',
    dateStyle: 'long',
    timeStyle: 'short',
  }) + ' IST';
  try {
    const info = await transporter.sendMail({
      from:    `"Bid Bison" <${fromEmail}>`,
      to:      NOTIFY_EMAILS,
      subject: `New user joined Bid Bison — ${name} (${email})`,
      html:    notifyEmailHtml(name, email, joinedAt),
    });
    console.log(`[mail] New-user notification sent to ${NOTIFY_EMAILS.join(', ')} — messageId: ${info.messageId}`);
  } catch (err) {
    console.error(`[mail] Failed to send new-user notification:`, err);
    throw err;
  }
}
