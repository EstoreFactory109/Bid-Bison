import type { Request, Response } from 'express';
import type { RowDataPacket } from 'mysql2/promise';
import { userManagementService, EMAIL_TAKEN } from '../services/user-management.service.js';
import { buildAdminUsersKey, getCached, setCached, invalidateAdminUsersList } from '../utils/cache.util.js';
import { getTenantPool } from '../lib/tenant-db.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { stripeClient } from '../lib/stripe.client.js';
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  serverError,
} from '../utils/response.util.js';
import { clientErrorMessage } from '../utils/client-error.util.js';

export const userController = {
  // GET /api/v1/user/country-stats
  async getCountryStats(_req: Request, res: Response): Promise<void> {
    try {
      const data = await userManagementService.getCountryStats();
      res.json({ data });
    } catch {
      serverError(res, 'Failed to fetch country stats.');
    }
  },

  // GET /api/v1/user/source-stats — signups per acquisition source (admin Source filter)
  async getSourceStats(_req: Request, res: Response): Promise<void> {
    try {
      const data = await userManagementService.getSourceStats();
      res.json({ data });
    } catch {
      serverError(res, 'Failed to fetch source stats.');
    }
  },

  // GET /api/v1/user
  async listUsers(req: Request, res: Response): Promise<void> {
    try {
      const {
        page,
        search,
        sort_by,
        sort_order,
        plan_status,
        user_type,
        date_from,
        date_to,
        source,
      } = req.query as Record<string, string | undefined>;
      // Frontend sends "per-page" (dash); also accept "per_page" (underscore)
      const perPage = (req.query['per_page'] ?? req.query['per-page']) as string | undefined;
      // Joining-date range filter — unix seconds, computed client-side from the picked dates.
      const createdFrom = date_from && Number.isFinite(Number(date_from)) ? Number(date_from) : undefined;
      const createdTo   = date_to   && Number.isFinite(Number(date_to))   ? Number(date_to)   : undefined;

      const cacheKey = buildAdminUsersKey({ page, search, sort_by, sort_order, plan_status, user_type, per_page: perPage, date_from, date_to, source });
      const cached = await getCached(cacheKey);
      if (cached) {
        res.status(200).json(cached);
        return;
      }

      const data = await userManagementService.listUsers({
        page:         page      ? Number(page)      : undefined,
        pageSize:     perPage   ? Number(perPage)   : undefined,
        search,
        sortBy:       sort_by,
        sortOrder:    sort_order,
        stripeStatus: plan_status,
        userType:     user_type ? Number(user_type) : undefined,
        createdFrom,
        createdTo,
        source,
      });
      void setCached(cacheKey, data);
      res.status(200).json(data);
    } catch {
      serverError(res, 'Something went wrong on get user list');
    }
  },

  // GET /api/v1/user/export
  async exportUsers(req: Request, res: Response): Promise<void> {
    try {
      const { search, sort_by, sort_order, plan_status, user_type, date_from, date_to, source } =
        req.query as Record<string, string | undefined>;
      const createdFrom = date_from && Number.isFinite(Number(date_from)) ? Number(date_from) : undefined;
      const createdTo   = date_to   && Number.isFinite(Number(date_to))   ? Number(date_to)   : undefined;
      const data = await userManagementService.exportUsers({
        search,
        sortBy:       sort_by,
        sortOrder:    sort_order,
        stripeStatus: plan_status,
        userType:     user_type ? Number(user_type) : undefined,
        createdFrom,
        createdTo,
        source,
      });

      // Fetch SP/Ads/Card connection status for all users in batches of 10
      type ConnInfo = { sp: boolean; ads: boolean; card: boolean };
      const connMap = new Map<number, ConnInfo>();

      const fetchConn = async (u: (typeof data)[number]): Promise<void> => {
        let card = false;
        if ((u as any).stripe_id) {
          try {
            const customer = await stripeClient.getCustomer((u as any).stripe_id);
            if (customer && !('deleted' in customer)) {
              const c = customer as import('stripe').default.Customer;
              card = !!(c.invoice_settings?.default_payment_method || c.default_source);
            }
          } catch { /* Stripe unavailable */ }
        }
        let sp = false, ads = false;
        const dbName: string | null | undefined = (u as any).db_name;
        if (dbName) {
          try {
            const pool = getTenantPool(dbName);
            const [rows] = await pool.query<RowDataPacket[]>(
              `SELECT credential_type FROM user_credentials WHERE status = 1 AND deleted_at IS NULL`,
            );
            const types = new Set(rows.map((r) => String(r['credential_type'])));
            sp  = types.has('SP-API');
            ads = types.has('Advertising-API');
          } catch { /* tenant DB unavailable */ }
        }
        connMap.set(u.id, { sp, ads, card });
      };

      const BATCH = 10;
      for (let i = 0; i < data.length; i += BATCH) {
        await Promise.all(data.slice(i, i + BATCH).map(fetchConn));
      }

      const userTypeLabel = (type: number): string => {
        if (type === 2) return 'Agency';
        if (type === 3) return 'Seller';
        if (type === 4) return 'Organization';
        return 'Admin';
      };

      const yesNo = (v: boolean) => v ? 'Yes' : 'No';
      const escapeCell = (val: unknown): string =>
        `"${String(val ?? '').replace(/"/g, '""')}"`;

      const PHONE_CODES: Record<string, string> = {
        AF:'93',AU:'61',BD:'880',BR:'55',CA:'1',CN:'86',EG:'20',FR:'33',DE:'49',
        IN:'91',ID:'62',IT:'39',JP:'81',MX:'52',NL:'31',NZ:'64',NG:'234',PK:'92',
        PH:'63',PL:'48',RU:'7',SA:'966',SG:'65',ZA:'27',KR:'82',ES:'34',SE:'46',
        TR:'90',AE:'971',GB:'44',US:'1',VN:'84',
      };
      const formatPhone = (no: string | null | undefined, cc: string | null | undefined): string => {
        if (!no) return '';
        if (!cc) return no;
        const code = PHONE_CODES[String(cc).toUpperCase()];
        if (!code) return no;
        const prefix = `+${code}`;
        return no.startsWith(prefix) ? no : `${prefix} ${no}`;
      };

      const headers = [
        'Name', 'Email', 'Contact No', 'Company Name',
        'User Type', 'Card Connected', 'First Payment', 'Seller Account', 'Ads Account',
        'Sales (30d)', 'Sales Marketplace', 'Products',
        'Pending Reports', 'Plan Status', 'Joining Date',
        'Source', 'Campaign',
      ];
      const rows = data.map(u => {
        const conn = connMap.get(u.id) ?? { sp: false, ads: false, card: false };
        return [
          u.name          ?? '',
          u.email         ?? '',
          formatPhone(u.contact_no, u.country_code),
          u.company_name  ?? '',
          userTypeLabel(u.user_type),
          yesNo(conn.card),
          u.first_paid_at ? new Date(u.first_paid_at * 1000).toISOString().split('T')[0] : '',
          yesNo(conn.sp),
          yesNo(conn.ads),
          u.sales_30d != null
            ? `${getMarketplaceById(u.sales_30d_marketplace_id ?? '')?.currency_code ?? ''} ${u.sales_30d}`.trim()
            : '',
          getMarketplaceById(u.sales_30d_marketplace_id ?? '')?.name ?? u.sales_30d_marketplace_id ?? '',
          u.products_count != null ? String(u.products_count) : '',
          String(u.pending_reports ?? 0),
          u.stripe_status ?? '',
          u.updated_at ? new Date(u.updated_at * 1000).toISOString().split('T')[0] : '',
          u.acq_source   ?? '',
          u.acq_campaign ?? '',
        ];
      });

      const csv = [
        headers.map(escapeCell).join(','),
        ...rows.map(row => row.map(escapeCell).join(',')),
      ].join('\r\n');

      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', 'attachment; filename="users.csv"');
      res.status(200).send('﻿' + csv);
    } catch {
      serverError(res, 'Something went wrong on export users');
    }
  },

  // POST /api/v1/user/check-email
  async checkEmail(req: Request, res: Response): Promise<void> {
    try {
      const { email } = req.body as { email?: string };
      if (!email) {
        badRequest(res, 'email is required');
        return;
      }
      const result = await userManagementService.checkEmail(email);
      res.status(200).json(result);
    } catch {
      serverError(res, 'Something went wrong on user email check');
    }
  },

  // POST /api/v1/user
  async createUser(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as {
        name?: string;
        email?: string;
        password?: string;
        contact_no?: string;
        user_type?: string;
        seller_name?: string;
        company_name?: string;
        seller_id?: string;
        stripe_status?: string;
      };

      if (!body.name || !body.email || !body.password) {
        badRequest(res, 'name, email, and password are required');
        return;
      }

      const user = await userManagementService.createUser({
        name:         body.name,
        email:        body.email,
        password:     body.password,
        contact_no:   body.contact_no,
        user_type:    body.user_type,
        seller_name:  body.seller_name,
        company_name: body.company_name,
        seller_id:    body.seller_id,
        stripe_status: body.stripe_status,
      });

      void invalidateAdminUsersList();
      res.status(200).json(user);
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on add user');
      if (message === EMAIL_TAKEN) {
        conflict(res, message);
      } else {
        serverError(res, message);
      }
    }
  },

  // POST /api/v1/user/:id
  async updateUser(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      const body   = req.body as {
        name?: string;
        email?: string;
        contact_no?: string;
        country_code?: string;
        user_type?: string;
        seller_name?: string;
        company_name?: string;
        seller_id?: string;
        stripe_status?: string;
        email_subscribed?: number;
      };

      const emailSubscribed = body.email_subscribed !== undefined
        ? (Number(body.email_subscribed) === 0 ? 0 : 1)
        : undefined;
      const user = await userManagementService.updateUser(id, { ...body, email_subscribed: emailSubscribed });
      void invalidateAdminUsersList();
      res.status(200).json({ status: true, message: 'User updated successfully.', data: user });
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on update user');
      if (message === 'User not found') {
        notFound(res, message);
      } else if (message.startsWith('Invalid status') || message === 'Invalid email address.') {
        badRequest(res, message);
      } else if (message === EMAIL_TAKEN) {
        conflict(res, message);
      } else {
        serverError(res, message);
      }
    }
  },

  // DELETE /api/v1/user/:id
  async deleteUser(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      await userManagementService.deleteUser(id);
      void invalidateAdminUsersList();
      res.status(200).json({ success: true, message: 'User Deleted.' });
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on delete user');
      if (message === 'User not found') {
        notFound(res, message);
      } else {
        serverError(res, message);
      }
    }
  },

  // PUT /api/v1/user/update-profile  (self-service — any authenticated user)
  async updateSelfProfile(req: Request, res: Response): Promise<void> {
    try {
      const userId = String(req.user!.id);
      const { name, contact_no, country_code } = req.body as { name?: string; contact_no?: string; country_code?: string };
      const data = await userManagementService.updateSelfProfile(userId, { name, contact_no, country_code });
      res.status(200).json({ status: true, message: 'Profile updated successfully', data });
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on profile update');
      serverError(res, message);
    }
  },

  // PUT /api/v1/user/change-password  (self-service — any authenticated user)
  async changeOwnPassword(req: Request, res: Response): Promise<void> {
    try {
      const userId = String(req.user!.id);
      const { current_password, new_password } = req.body as {
        current_password?: string;
        new_password?:     string;
      };
      if (!current_password || !new_password) {
        badRequest(res, 'current_password and new_password are required');
        return;
      }
      if (new_password.length < 6) {
        badRequest(res, 'new_password must be at least 6 characters');
        return;
      }
      const result = await userManagementService.changeOwnPassword(userId, current_password, new_password);
      res.status(200).json({ status: true, ...result });
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on password change');
      if (message === 'Current password is incorrect') {
        res.status(400).json({ status: false, message });
      } else {
        serverError(res, message);
      }
    }
  },

  // PUT /api/v1/user/default-marketplace
  async setDefaultMarketplace(req: Request, res: Response): Promise<void> {
    try {
      const userId      = req.user!.id;
      const { marketplace_id } = req.body as { marketplace_id?: string };

      if (!marketplace_id) {
        badRequest(res, 'marketplace_id is required');
        return;
      }

      const result = await userManagementService.setDefaultMarketplace(userId, marketplace_id);
      res.status(200).json(result);
    } catch {
      serverError(res, 'Something went wrong on user default marketplace');
    }
  },

  // GET /api/v1/user/switch-user/:id
  async switchUser(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      // Admin impersonation: stamp the caller (admin) id so the minted token
      // keeps full access even into a suspended agency.
      const result  = await userManagementService.switchUser(id, req.user?.id);
      res.status(200).json(result);
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on switch user');
      if (message === 'User not found') {
        notFound(res, message);
      } else {
        serverError(res, message);
      }
    }
  },

  // GET /api/v1/user/get-all-sub-user
  async getAllSubUsers(req: Request, res: Response): Promise<void> {
    try {
      const userId = req.user!.id;
      const { search, page, per_page } = req.query as { search?: string; page?: string; per_page?: string };
      const data = await userManagementService.getAllSubUsers(userId, {
        search,
        page:     page     ? Number(page)     : undefined,
        pageSize: per_page ? Number(per_page) : undefined,
      });
      res.status(200).json(data);
    } catch {
      serverError(res, 'Something went wrong on get sub user list');
    }
  },

  // GET /api/v1/user/switch-sub-user/:id
  async switchSubUser(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      const { parent_user_id } = req.query as { parent_user_id?: string };

      if (!parent_user_id) {
        badRequest(res, 'parent_user_id is required');
        return;
      }

      const result = await userManagementService.switchSubUser(id, parent_user_id, req.user?.id);
      res.status(200).json(result);
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on switch sub user');
      if (message === 'Forbidden') {
        forbidden(res, 'You are not allowed to access this client.');
      } else if (
        message === 'User not found' ||
        message === 'Sub-user not found' ||
        message === 'Parent user not found'
      ) {
        notFound(res, message);
      } else {
        serverError(res, message);
      }
    }
  },

  // ── Agency portal: admin agency listing ─────────────────────────────────────

  // GET /api/v1/user/agencies  (admin only)
  async listAgencies(req: Request, res: Response): Promise<void> {
    try {
      const { page, search, sort_by, sort_order, plan_status } = req.query as Record<string, string | undefined>;
      const perPage = (req.query['per_page'] ?? req.query['per-page']) as string | undefined;
      const data = await userManagementService.listAgencies({
        page:         page    ? Number(page)    : undefined,
        pageSize:     perPage ? Number(perPage) : undefined,
        search,
        sortBy:       sort_by,
        sortOrder:    sort_order,
        stripeStatus: plan_status,
      });
      res.status(200).json(data);
    } catch {
      serverError(res, 'Something went wrong on get agency list');
    }
  },

  // ── Agency portal: self-service client management ───────────────────────────

  // POST /api/v1/user/agency/client
  async createAgencyClient(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;
      const body = req.body as {
        name?: string;
        email?: string;
        password?: string;
        contact_no?: string;
        country_code?: string;
        seller_name?: string;
        company_name?: string;
      };
      if (!body.name || !body.email || !body.password || !body.contact_no) {
        badRequest(res, 'name, email, password, and contact_no are required');
        return;
      }
      const client = await userManagementService.createAgencyClient({
        agencyId,
        name:         body.name,
        email:        body.email,
        password:     body.password,
        contact_no:   body.contact_no,
        country_code: body.country_code,
        seller_name:  body.seller_name,
        company_name: body.company_name,
      });
      res.status(200).json({ status: true, message: 'Client created successfully.', data: client });
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on create client');
      if (message === EMAIL_TAKEN) {
        conflict(res, message);
      } else if (message === 'Only agencies can manage clients' || message === 'Forbidden') {
        forbidden(res, message);
      } else if (message === 'Agency not found') {
        notFound(res, message);
      } else {
        serverError(res, message);
      }
    }
  },

  // POST /api/v1/user/agency/client/:id
  async updateAgencyClient(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;
      const { id } = req.params as { id: string };
      const body = req.body as { name?: string; contact_no?: string; country_code?: string | null };
      const client = await userManagementService.updateAgencyClient(agencyId, id, body);
      res.status(200).json({ status: true, message: 'Client updated successfully.', data: client });
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on update client');
      if (message === 'Forbidden' || message === 'Only agencies can manage clients') {
        forbidden(res, 'You are not allowed to manage this client.');
      } else {
        serverError(res, message);
      }
    }
  },

  // GET /api/v1/user/agency/login-as/:id
  async agencyLoginAsClient(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;
      const { id } = req.params as { id: string };
      const result = await userManagementService.agencyLoginAsClient(agencyId, id);
      res.status(200).json(result);
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on client login');
      if (message === 'Forbidden' || message === 'Only agencies can manage clients') {
        forbidden(res, 'You are not allowed to access this client.');
      } else if (message === 'Client not found' || message === 'Agency not found') {
        notFound(res, message);
      } else {
        serverError(res, message);
      }
    }
  },

  // DELETE /api/v1/user/agency/client/:id
  async deleteAgencyClient(req: Request, res: Response): Promise<void> {
    try {
      const agencyId = req.user!.id;
      const { id } = req.params as { id: string };
      await userManagementService.deleteAgencyClient(agencyId, id);
      res.status(200).json({ status: true, message: 'Client deleted.' });
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on delete client');
      if (message === 'Forbidden' || message === 'Only agencies can manage clients') {
        forbidden(res, 'You are not allowed to manage this client.');
      } else {
        serverError(res, message);
      }
    }
  },

  // GET /api/v1/user/client-invitation-mail/:id
  async sendClientInvitationMail(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      await userManagementService.sendClientInvitationMail(id);
      res.status(200).json({ success: true, message: 'Client invitation mail send successfully.' });
    } catch (err) {
      const message = clientErrorMessage(err, 'Something went wrong on client invitation');
      if (message === 'User not found') {
        notFound(res, message);
      } else {
        serverError(res, message);
      }
    }
  },

  // GET /api/v1/user/get-all-seller
  async getAllSellers(_req: Request, res: Response): Promise<void> {
    try {
      const data = await userManagementService.getAllSellers();
      res.status(200).json(data);
    } catch {
      serverError(res, 'Something went wrong on get all seller list');
    }
  },
};
