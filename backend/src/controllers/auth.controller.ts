import type { Request, Response } from 'express';
import { authService, EsfSignInRequired } from '../services/auth.service.js';
import { countries } from '../utils/countries.js';
import type { AcquisitionInput, LoginInput, OtpPurpose } from '../models/user.model.js';
import {
  ok,
  badRequest,
  unauthorized,
  conflict,
  notFound,
  serverError,
} from '../utils/response.util.js';
import { clientErrorMessage } from '../utils/client-error.util.js';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LEN = 6;

export const authController = {
  async signup(req: Request, res: Response): Promise<void> {
    const { name, first_name, last_name, email, password, contact_no, country_code, acquisition } = req.body as {
      name?: string;
      first_name?: string;
      last_name?: string;
      email?: string;
      password?: string;
      contact_no?: string;
      country_code?: string;
      acquisition?: AcquisitionInput;
    };

    const firstName = first_name?.trim() ?? '';
    const lastName  = last_name?.trim() ?? '';
    // `users.name` stays the single display name the whole app reads (emails, the
    // tenant DB slug, team notifications), so it is composed here rather than
    // leaving every consumer to join the parts itself. A caller that still posts
    // only `name` keeps working.
    const fullName = [firstName, lastName].filter(Boolean).join(' ') || (name?.trim() ?? '');

    if (!fullName || !email || !password) {
      badRequest(res, 'first_name, last_name, email, and password are required');
      return;
    }
    if (!EMAIL_RE.test(email)) {
      badRequest(res, 'Invalid email format');
      return;
    }
    if (password.length < MIN_PASSWORD_LEN) {
      badRequest(res, `Password must be at least ${MIN_PASSWORD_LEN} characters`);
      return;
    }

    try {
      const result = await authService.signup({
        name: fullName,
        first_name: firstName || undefined,
        last_name:  lastName  || undefined,
        email, password, contact_no, country_code,
        // IP and user agent come from the request, never the body: they are what
        // Meta matches a server-side event against.
        acquisition: { ...acquisition, ip: req.ip, user_agent: req.headers?.['user-agent'] },
      });
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      const message = clientErrorMessage(err, 'Failed to send signup OTP');
      if (message === 'Email already exists') {
        conflict(res, message);
      } else {
        serverError(res, 'Failed to send signup OTP');
      }
    }
  },

  async sendOtp(req: Request, res: Response): Promise<void> {
    const { email } = req.body as {
      email?: string;
    };

    if (!email) {
      badRequest(res, 'email is required');
      return;
    }
    if (!EMAIL_RE.test(email)) {
      badRequest(res, 'Invalid email format');
      return;
    }

    try {
      const result = await authService.sendOtp({ email });
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      const message = clientErrorMessage(err, 'Failed to send OTP');
      serverError(res, message);
    }
  },

  async forgotPassword(req: Request, res: Response): Promise<void> {
    const { email } = req.body as { email?: string };

    if (!email) {
      badRequest(res, 'email is required');
      return;
    }
    if (!EMAIL_RE.test(email)) {
      badRequest(res, 'Invalid email format');
      return;
    }

    try {
      const result = await authService.forgotPassword({ email });
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      const message = clientErrorMessage(err, 'Failed to send OTP');
      serverError(res, message);
    }
  },

  async login(req: Request, res: Response): Promise<void> {
    const { email, password } = req.body as LoginInput;

    if (!email || !password) {
      badRequest(res, 'email and password are required');
      return;
    }
    if (!EMAIL_RE.test(email)) {
      badRequest(res, 'Invalid email format');
      return;
    }

    try {
      const result = await authService.login({ email, password });
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      if (err instanceof EsfSignInRequired) {
        res.status(409).json({ success: false, code: err.code, message: err.message });
        return;
      }
      const message = clientErrorMessage(err, 'Login failed');
      unauthorized(res, message);
    }
  },

  async userToken(req: Request, res: Response): Promise<void> {
    const userId = req.user?.id;
    if (!userId) {
      unauthorized(res, 'Unauthorized');
      return;
    }
    try {
      const impersonation = req.impersonated && req.impersonatorId
        ? { by: req.impersonatorId, role: req.impersonatorRole }
        : undefined;
      const result = await authService.refreshToken(userId, impersonation);
      // A common-login session is never stretched into a 7-day token (it would outlive a sign-out on eStore Factory): fresh
      // user data, the same token. The client exchanges the eStore Factory cookie again when it expires (POST /esf/session).
      if (req.esfSession && !impersonation) {
        const bearer = String(req.headers['authorization'] ?? '').slice(7);
        res.status(200).json({ success: true, auth_token: bearer, user_data: { ...result.user_data, login_source: 'esf' } });
        return;
      }
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      const message = clientErrorMessage(err, 'Token refresh failed');
      unauthorized(res, message);
    }
  },

  async verifyOtp(req: Request, res: Response): Promise<void> {
    const { email, otp, purpose } = req.body as { email?: string; otp?: string; purpose?: OtpPurpose };

    if (!email || !otp || !purpose) {
      badRequest(res, 'email, otp, and purpose are required');
      return;
    }

    try {
      const result = await authService.verifyOtp(email, otp, purpose);
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      const message = clientErrorMessage(err, 'Verification failed');
      badRequest(res, message);
    }
  },

  checkMigrationStatus(_req: Request, res: Response): void {
    res.status(200).json({ success: true, migrated: true });
  },

  async resetPassword(req: Request, res: Response): Promise<void> {
    const body = req.body as {
      email?: string;
      otp?: string;
      verification_code?: string;
      new_password?: string;
    };
    const otp = body.otp ?? body.verification_code;

    if (!body.email || !otp || !body.new_password) {
      badRequest(res, 'email, otp (or verification_code), and new_password are required');
      return;
    }
    if (body.new_password.length < MIN_PASSWORD_LEN) {
      badRequest(res, `Password must be at least ${MIN_PASSWORD_LEN} characters`);
      return;
    }

    try {
      const result = await authService.resetPassword(body.email, otp, body.new_password);
      res.status(200).json({ success: true, ...result });
    } catch (err) {
      const message = clientErrorMessage(err, 'Password reset failed');
      badRequest(res, message);
    }
  },

  getCountries(_req: Request, res: Response): void {
    res.status(200).json({ success: true, countries });
  },

  // GET /api/v1/filter-data — static enum data used for dropdown filters
  filterData(_req: Request, res: Response): void {
    res.status(200).json({
      success: true,
      campaign_type: {
        SPONSORED_PRODUCTS: 'Sponsored Products',
        SPONSORED_BRANDS:   'Sponsored Brands',
        SPONSORED_DISPLAY:  'Sponsored Display',
        SPONSORED_TELEVISION: 'Sponsored TV',
      },
      campaign_status: {
        ENABLED:  'ENABLED',
        PAUSED:   'PAUSED',
        ARCHIVED: 'ARCHIVED',
      },
      keyword_status: {
        enabled:  'ENABLED',
        paused:   'PAUSED',
        archived: 'ARCHIVED',
      },
      keyword_type: {
        exact:  'Exact',
        broad:  'Board',
        phrase: 'Phrase',
      },
      product_ad_status: {
        Advertised:     'Advertised',
        'Non Advertised': 'Non Advertised',
      },
      targeting_type: {
        manual: 'Manual',
        auto:   'Auto',
      },
      match_type: {
        EXACT:  'Exact',
        BROAD:  'Broad',
        PHRASE: 'Phrase',
      },
      keyword_state: {
        ENABLED:  'ENABLED',
        PAUSED:   'PAUSED',
        DISABLED: 'DISABLED',
      },
      metrics: {
        impressions:         'Impressions',
        clicks:              'Clicks',
        spend:               'Cost',
        sales:               'Total Sales',
        orders:              'Orders',
        units_sold:          'Units Sold',
        CPC:                 'CPC',
        ACoS:                'ACoS',
        RoAS:                'RoAS',
        CTR:                 'CTR',
        CPM:                 'CPM',
        SPM:                 'SPM',
        total_acos:          'Total ACoS',
        RoAS_per:            'RoAS %',
        unit_ordered:        'Orderes',
        SPC:                 'SPC',
        sales14d:            'Attributed Sales',
        ad_sales_percentage: 'Ad Sales Percentage',
        CVR:                 'Conversion Rate',
      },
    });
  },

  // POST /api/v1/check-migration-status — polls user DB migration status
  async checkMigrationStatusById(req: Request, res: Response): Promise<void> {
    const { user_id } = req.body as { user_id?: string };
    if (!user_id) {
      badRequest(res, 'user_id is required');
      return;
    }
    try {
      const { userRepository: repo } = await import('../repositories/user.repository.js');
      const user = await repo.findById(user_id);
      if (!user) {
        notFound(res, 'User not found.');
        return;
      }
      // The setup screen waits on the CORE tables, not the full schema — those four
      // are all onboarding touches, and they land within about a second of signup.
      // The remaining ~87 report tables keep building in the background while the
      // user connects Amazon, so gating the screen on migration_status would put
      // the multi-minute wait straight back.
      const status = user.core_migration_status as number;
      const message = status === 1
        ? 'Account setup complete.'
        : status === 2
          ? 'Account setup failed. Please contact support.'
          : 'Account setup in progress.';
      res.status(200).json({
        success: true,
        migration_status: status,
        // The real full-schema state, for admin/diagnostics. Deliberately not what
        // the client gates on.
        full_migration_status: user.migration_status as number,
        message,
      });
    } catch {
      serverError(res, 'Something went wrong.');
    }
  },
};
