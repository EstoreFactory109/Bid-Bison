import nodemailer from 'nodemailer';

const smtpHost = process.env['SMTP_HOST'] ?? 'email-smtp.us-east-1.amazonaws.com';
const smtpPort = Number(process.env['SMTP_PORT'] ?? '587');
const smtpUser = process.env['SMTP_USER_NAME'];
const smtpPass = process.env['SMTP_PASSWORD'];
const fromEmail = process.env['SUPPORT_EMAIL'] ?? smtpUser ?? 'no-reply@bidbison.com';

const transporter = nodemailer.createTransport({
  host: smtpHost,
  port: smtpPort,
  secure: smtpPort === 465,
  auth: smtpUser && smtpPass ? { user: smtpUser, pass: smtpPass } : undefined,
});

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
