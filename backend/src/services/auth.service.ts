import jwt from 'jsonwebtoken';
import { userRepository } from '../repositories/user.repository.js';
import { hashPassword, comparePassword } from '../utils/hash.js';
import { generateOtp, OTP_TTL_SECONDS, otpMatchesStored, parseOtpToInt } from '../utils/otp.js';
import { AUTH_EMAILS_HANDLED_BY_ESF, logAuthEmailSkipped, sendOtpEmail, sendWelcomeEmail, sendNewUserNotification } from './mail.service.js';
import { emailSequenceQueue, DAY_MS } from '../queues/email-sequence.queue.js';
import type { EmailJobData } from '../queues/email-sequence.queue.js';
import { dbProvisionerService } from './db-provisioner.service.js';
import { agencyAccessService } from './agency-access.service.js';
import { isUserAllowedNow } from '../utils/autopilot-access.util.js';
import { appSettingsRepository } from '../repositories/app-settings.repository.js';
import { isLifecycleFlowEnabled } from '../config/lifecycle-flows.js';
import { lifecycleEventService } from './lifecycle-event.service.js';
import { logger } from '../utils/logger.js';
import { isAccountManager, isAgencyUserType, isSellerOrOrganization } from '../constants/user-types.js';
import { generateUserToken, type ImpersonatorRole } from '../utils/auth-token.js';
import { toAcquisitionColumns } from '../utils/acquisition.util.js';
import { conversionTrackingService } from './conversion-tracking.service.js';
import { jwtConfig } from '../config/jwt.config.js';
import type {
  SignupInput,
  LoginInput,
  AuthResponse,
  UserPublic,
  User,
  OtpPurpose,
} from '../models/user.model.js';

// How long after signup the team is told an account still has no card on file —
// long enough that a genuinely interested user has had a chance to add one,
// short enough that the lead is still warm. Override with CARD_NUDGE_DELAY_HOURS.
const CARD_NUDGE_DELAY_HOURS = Number(process.env['CARD_NUDGE_DELAY_HOURS'] ?? '48');
const CARD_NUDGE_DELAY_MS =
  (Number.isFinite(CARD_NUDGE_DELAY_HOURS) && CARD_NUDGE_DELAY_HOURS > 0 ? CARD_NUDGE_DELAY_HOURS : 48) *
  60 * 60 * 1000;

function generateToken(user: { id: number; email: string }): string {
  return jwt.sign(
    { id: String(user.id), email: user.email },
    jwtConfig.secret,
    {
      issuer:    jwtConfig.issuer,
      audience:  jwtConfig.audience,
      jwtid:     jwtConfig.jwtId,
      expiresIn: jwtConfig.expiresIn,
    }
  );
}

// Exported so subscription responses can reuse the exact same sanitization
// when returning `user_data` (e.g. after checkout / cancel / details).
export function toPublic(user: User): UserPublic {
  const {
    password: _p,
    verification_code: _vc,
    db_name: _dn,
    // migration_status intentionally kept — login page uses it to redirect to /account-setup
    amazon_advertising_client_secret: _cs,
    amazon_advertising_access_token: _at,
    amazon_advertising_refresh_token: _rt,
    amazon_advertising_response: _ar,
    amazon_advertising_token_type: _tt,
    amazon_advertising_access_token_expiry: _ae,
    // Tracking identifiers: backend-only, the browser has no use for them.
    acquisition: _aq,
    fbp: _fbp,
    fbc: _fbc,
    signup_ip: _ip,
    signup_user_agent: _ua,
    ...pub
  } = user;
  void _p; void _vc; void _dn;
  void _cs; void _at; void _rt; void _ar; void _tt; void _ae;
  void _aq; void _fbp; void _fbc; void _ip; void _ua;
  return pub as UserPublic;
}

function isEmailVerified(user: User): boolean {
  return user.email_verify === 1;
}

function otpStillValid(user: User): boolean {
  const issued = user.updated_at;
  if (issued === null || issued === undefined) return false;
  return Math.floor(Date.now() / 1000) - issued <= OTP_TTL_SECONDS;
}


/**
 * A seller who now signs in on eStore Factory (their account was linked: sf_user_id set). Bid Bison's own form and
 * password reset send them there, so they keep one password. Agencies move too. Staff and agency clients are never linked
 * this way and keep this form.
 */
export class EsfSignInRequired extends Error {
  readonly code = 'USE_ESF_SIGN_IN';
  constructor() {
    super('Your Bid Bison account now uses your eStore Factory sign-in.');
  }
}

async function signsInOnEsf(user: { id: number | string; user_type: number | null; parent?: number | null; sf_user_id?: string | null }): Promise<boolean> {
  const type = Number(user.user_type);
  if (!user.sf_user_id || !(isSellerOrOrganization(type) || isAgencyUserType(type))) return false;
  if (Number(user.parent ?? 0) !== 0) return false;
  return !(await userRepository.isAgencyManaged(user.id));
}

export const authService = {
  async signup(input: SignupInput): Promise<{ message: string }> {
    const existing = await userRepository.findByEmail(input.email);
    if (existing && isEmailVerified(existing)) throw new Error('Email already exists');

    const hashedPassword = await hashPassword(input.password);
    const otp = generateOtp();
    const otpCode = parseOtpToInt(otp);
    if (otpCode === null) throw new Error('Failed to generate OTP');

    const pendingUser = await userRepository.upsertPendingSignup({
      name:         input.name,
      first_name:   input.first_name,
      last_name:    input.last_name,
      email:        input.email,
      password:     hashedPassword,
      contact_no:   input.contact_no,
      country_code: input.country_code,
      acquisition:  toAcquisitionColumns(input.acquisition),
      otpCode,
    });

    // Sign-up codes and the "verify your email" reminder come from eStore Factory now.
    if (AUTH_EMAILS_HANDLED_BY_ESF) {
      logAuthEmailSkipped('sign-up OTP email and otp-reminder', input.email);
      return { message: 'OTP sent successfully' };
    }

    await sendOtpEmail(input.email, otp);

    // Remind unverified users 24 h later if they haven't verified yet
    emailSequenceQueue
      .add(
        'otp-reminder',
        { type: 'otp-reminder', userId: String(pendingUser.id), email: input.email, name: input.name },
        { jobId: `email-otp-reminder-${pendingUser.id}`, delay: 15 * 60 * 1000 },
      )
      .catch((err: unknown) => {
        logger.warn(`signup: failed to queue otp-reminder for userId=${pendingUser.id}: ${String(err)}`);
      });

    return { message: 'OTP sent successfully' };
  },

  async sendOtp(input: { email: string }): Promise<{ message: string }> {
    const user = await userRepository.findByEmail(input.email);
    if (!user) return { message: 'If this email is registered, an OTP has been sent' };

    const otp = generateOtp();
    const otpCode = parseOtpToInt(otp);
    if (otpCode === null) return { message: 'If this email is registered, an OTP has been sent' };

    await userRepository.setVerificationCode(user.id, otpCode);
    if (AUTH_EMAILS_HANDLED_BY_ESF) logAuthEmailSkipped('OTP email (resend)', input.email);
    else await sendOtpEmail(input.email, otp);

    return { message: 'If this email is registered, an OTP has been sent' };
  },

  async completeSignup(input: { email: string; otp: string }): Promise<AuthResponse> {
    const user = await userRepository.findByEmail(input.email);
    if (!user) throw new Error('User not found');
    if (isEmailVerified(user)) throw new Error('Email already verified');
    if (user.verification_code === null || user.verification_code === undefined) {
      throw new Error('No pending verification');
    }

    if (!otpStillValid(user)) {
      await userRepository.clearVerificationCode(user.id);
      throw new Error('OTP expired');
    }

    if (!otpMatchesStored(input.otp, user.verification_code)) {
      throw new Error('Invalid OTP');
    }

    await userRepository.verifyUserEmail(user.id);
    await dbProvisionerService.provisionUserDb(user.id, user.name);
    const verifiedUser = await userRepository.findById(user.id);
    if (!verifiedUser) throw new Error('User not found');

    // Deliberately NOT calling schedulerService.registerForUser() here.
    //
    // It schedules one set of recurring jobs per connected marketplace, reading
    // them from the tenant's user_credentials — which at this exact moment is an
    // empty table, because the user has not been through onboarding yet. So it
    // always scheduled nothing. What it did do was call getTenantPool(), and that
    // opens a tenant pool (TENANT_DB_POOL_LIMIT, default 5) which is cached for
    // the life of the process and never evicted. Every signup therefore leaked
    // five permanent connections to run one query that could only return zero
    // rows — a real contributor to hitting the server's connection ceiling.
    //
    // Nothing is lost by skipping it: user-setting.service calls registerForUser
    // once an Amazon account is actually connected (which is the first moment
    // there is anything to schedule), and schedulerService.start() re-scans every
    // provisioned tenant at boot.

    // No-card mode: when the admin "collect card at checkout" toggle is OFF,
    // start the 90-day no-card free trial immediately so the user lands in the
    // app already trialing. No-op when the toggle is ON — that flow starts its
    // (14-day) trial at Checkout instead. Never blocks signup: the user can
    // still subscribe via Checkout if this fails.
    let finalUser = verifiedUser;
    if (verifiedUser.db_name) {
      try {
        // Dynamic import avoids a static circular dependency
        // (subscription.service imports toPublic from this module).
        const { subscriptionService } = await import('./subscription.service.js');
        const started = await subscriptionService.startTrialIfNoCardMode(
          String(verifiedUser.id),
          verifiedUser.db_name,
          verifiedUser.email,
          verifiedUser.name,
        );
        if (started) {
          finalUser = (await userRepository.findById(user.id)) ?? verifiedUser;
        }
      } catch (err) {
        logger.warn(`completeSignup: no-card trial start failed for userId=${verifiedUser.id}: ${String(err)}`);
      }
    }

    // Admin notification only — welcome email to user is sent 15 min after they connect their account
    // sendWelcomeEmail(finalUser.email, finalUser.name ?? 'there').catch((err: unknown) => {
    //   logger.warn(`completeSignup: welcome email failed for userId=${finalUser.id}: ${String(err)}`);
    // });
    const phoneForNotify = [finalUser.country_code, finalUser.contact_no]
      .filter((p) => p != null && String(p).trim() !== '')
      .join(' ')
      .trim();
    sendNewUserNotification(finalUser.name ?? 'Unknown', finalUser.email, phoneForNotify).catch((err: unknown) => {
      logger.warn(`completeSignup: notify email failed for userId=${finalUser.id}: ${String(err)}`);
    });

    // Ad platforms: server copy of the browser's sign_up / CompleteRegistration.
    // Both carry `signup_<id>` as the event id, which is how Meta deduplicates them.
    void conversionTrackingService.trackSignup(finalUser.id);

    // Lifecycle sequence: Email1 fires immediately (unconditional), Email2-4 are
    // enqueued up front too but each self-gates on connection/engagement state at
    // fire time (see email-sequence.worker.ts) — so a user who connects in the
    // meantime simply causes those jobs to no-op rather than needing to be cancelled.
    //
    // With lifecycle flow 1 switched on (LIFECYCLE_FLOWS), its six emails replace
    // these four: the user enters flow 1 instead and none of Email1-4 is queued,
    // so nobody gets both sequences.
    const lifecycleJobs: Array<{ type: EmailJobData['type']; delay: number; suffix: string }> = isLifecycleFlowEnabled(1) ? [] : [
      { type: 'email1-connect-nudge',   delay: 0,              suffix: '1' },
      { type: 'email2-trust-objection', delay: DAY_MS,         suffix: '2' },
      { type: 'email3-live-call-offer', delay: 60 * 60 * 60 * 1000, suffix: '3' }, // ~60h (48-72h window midpoint)
      { type: 'email4-final-nudge',     delay: 6 * DAY_MS,     suffix: '4' },      // ~144h (5-7d window midpoint)
    ];
    void lifecycleEventService.emit(finalUser.id, 'signed_up');
    for (const j of lifecycleJobs) {
      emailSequenceQueue
        .add(
          j.type,
          { type: j.type, userId: String(finalUser.id), email: finalUser.email, name: finalUser.name ?? 'there' },
          { jobId: `email-${j.type}-${finalUser.id}`, delay: j.delay },
        )
        .catch((err: unknown) => {
          logger.warn(`completeSignup: failed to queue ${j.type} for userId=${finalUser.id}: ${String(err)}`);
        });
    }

    // Team alert, not a user email: ~48h from now, tell sales if this account
    // still has no card on file so they can call and offer a demo. Deterministic
    // jobId so a retried signup cannot queue it twice; the worker re-checks the
    // card, the plan and the agency relationship at fire time.
    emailSequenceQueue
      .add(
        'card-not-connected',
        {
          type:   'card-not-connected',
          userId: String(finalUser.id),
          email:  finalUser.email,
          name:   finalUser.name ?? 'there',
        },
        { jobId: `notify-card-not-connected-${finalUser.id}`, delay: CARD_NUDGE_DELAY_MS },
      )
      .catch((err: unknown) => {
        logger.warn(`completeSignup: failed to queue card-not-connected for userId=${finalUser.id}: ${String(err)}`);
      });

    return {
      auth_token: generateToken(finalUser),
      user_data: { ...toPublic(finalUser), login_source: 'signup' },
    };
  },

  async verifyOtp(
    email: string,
    otp: string,
    purpose: OtpPurpose,
  ): Promise<{ message: string; auth_token?: string; user_data?: UserPublic & { login_source: string } }> {
    if (purpose === 'signup') {
      const result = await this.completeSignup({ email, otp });
      return { message: 'Email verified successfully', ...result };
    }

    const user = await userRepository.findByEmail(email);
    if (!user) throw new Error('User not found');
    if (!isEmailVerified(user)) throw new Error('Account is not verified');
    if (user.verification_code === null || user.verification_code === undefined) {
      throw new Error('No pending OTP');
    }

    if (!otpStillValid(user)) {
      await userRepository.clearVerificationCode(user.id);
      throw new Error('OTP expired');
    }

    if (!otpMatchesStored(otp, user.verification_code)) {
      throw new Error('Invalid OTP');
    }

    return { message: 'OTP verified successfully. You can now reset your password using email, otp, and new_password.' };
  },

  async forgotPassword(input: { email: string }): Promise<{ message: string }> {
    const GENERIC_MSG = 'If this email is registered, an OTP has been sent';
    const user = await userRepository.findByEmail(input.email);
    if (!user || !isEmailVerified(user)) return { message: GENERIC_MSG };
    // A linked seller's password lives on eStore Factory: no Bid Bison code (the page points them to eStore Factory's reset).
    if (await signsInOnEsf(user)) {
      logAuthEmailSkipped('password reset OTP email', input.email);
      return { message: GENERIC_MSG };
    }

    // Everyone else (staff, agency clients, managed and not-yet-linked accounts) resets here, on Bid Bison's own page,
    // so their code is still sent, from eStore Factory.
    const otp = generateOtp();
    const otpCode = parseOtpToInt(otp);
    if (otpCode === null) return { message: GENERIC_MSG };

    await userRepository.setVerificationCode(user.id, otpCode);
    await sendOtpEmail(input.email, otp);

    return { message: GENERIC_MSG };
  },

  /** Requires `email`, numeric `otp` (or `verification_code`), and `new_password`. */
  async resetPassword(email: string, otp: string, newPassword: string): Promise<{ message: string }> {
    const user = await userRepository.findByEmail(email);
    if (!user) throw new Error('Invalid or expired OTP');

    if (user.verification_code === null || user.verification_code === undefined) {
      throw new Error('Invalid or expired OTP');
    }

    if (!otpStillValid(user)) {
      await userRepository.clearVerificationCode(user.id);
      throw new Error('Invalid or expired OTP');
    }

    if (!otpMatchesStored(otp, user.verification_code)) {
      throw new Error('Invalid or expired OTP');
    }

    const hashedPassword = await hashPassword(newPassword);
    await userRepository.updatePassword(user.id, hashedPassword);
    return { message: 'Password reset successfully' };
  },

  async login(input: LoginInput): Promise<AuthResponse> {
    const user = await userRepository.findByEmail(input.email);
    if (!user) throw new Error('Invalid credentials');
    if (isAccountManager(user.user_type)) {
      // A manager is created by an admin invite: until it is accepted there is no password
      // they know, and a disabled or removed manager must not get back in.
      if (user.deleted_at) throw new Error('Invalid credentials');
      if (!isEmailVerified(user)) throw new Error('Please accept the invitation email first to set your password.');
      if (Number(user.status) !== 1) throw new Error('This account has been disabled. Please contact your Bid Bison admin.');
    }
    if (!isEmailVerified(user)) throw new Error('Email is not verified');

    const valid = await comparePassword(input.password, user.password);
    if (!valid) throw new Error('Invalid credentials');
    // Checked only after the password, so this answer never tells a stranger which emails are linked.
    if (await signsInOnEsf(user)) throw new EsfSignInRequired();

    // Activity signal for the "connected but inactive" lifecycle email (Email6) —
    // stamped at login only, not per-request, to avoid a DB write on every API call.
    userRepository.stampLastActive(user.id).catch((err: unknown) => {
      logger.warn(`login: failed to stamp last_active_at for userId=${user.id}: ${String(err)}`);
    });

    const agencyState = await agencyAccessService.resolveAccessStateForUser(user);
    return {
      auth_token: generateToken(user),
      user_data:  { ...toPublic(user), login_source: 'direct_login', agency_state: agencyState },
    };
  },

  /**
   * `impersonation` carries the caller's `imp` / `imp_role` claims over to the new token.
   * Without it, refreshing an admin's or account manager's "inside the account" token
   * would hand back a plain seller token: no longer recognisable as staff, so it would
   * slip past the account manager revocation check and the account-settings block.
   */
  async refreshToken(
    userId: string | number,
    impersonation?: { by: string; role?: ImpersonatorRole },
  ): Promise<AuthResponse> {
    const user = await userRepository.findById(userId);
    if (!user) throw new Error('User not found');

    const agencyState = await agencyAccessService.resolveAccessStateForUser(user);

    // Whether this account can actually use Autopilot, resolved server-side because the
    // pilot allowlist lives in the environment and the client cannot see it.
    //
    // The sidebar needs this: without it every tenant is shown an "Autopilot" menu entry
    // that leads to a page telling them it is not available, which during a pilot is a dead
    // link for all but a handful of accounts. Under admin "Switch Account" the token
    // carries the TARGET user id, so this resolves for the account being viewed — an admin
    // inspecting a pilot seller sees exactly what that seller sees.
    const autopilotEnabled = await appSettingsRepository.getAutopilotEnabled().catch(() => false);

    const authToken = impersonation
      ? generateUserToken(user, { impersonatedBy: impersonation.by, impRole: impersonation.role })
      : generateToken(user);

    return {
      auth_token: authToken,
      user_data:  {
        ...toPublic(user),
        login_source: 'token_refresh',
        agency_state: agencyState,
        autopilot_enabled: autopilotEnabled,
      },
    };
  },
};
