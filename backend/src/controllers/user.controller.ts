import type { Request, Response } from 'express';
import { userManagementService } from '../services/user-management.service.js';
import { buildAdminUsersKey, getCached, setCached, invalidateAdminUsersList } from '../utils/cache.util.js';
import {
  badRequest,
  conflict,
  forbidden,
  notFound,
  serverError,
} from '../utils/response.util.js';

export const userController = {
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
      } = req.query as Record<string, string | undefined>;
      // Frontend sends "per-page" (dash); also accept "per_page" (underscore)
      const perPage = (req.query['per_page'] ?? req.query['per-page']) as string | undefined;

      const cacheKey = buildAdminUsersKey({ page, search, sort_by, sort_order, plan_status, user_type, per_page: perPage });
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
      const { search, sort_by, sort_order, plan_status, user_type } =
        req.query as Record<string, string | undefined>;
      const data = await userManagementService.exportUsers({
        search,
        sortBy:       sort_by,
        sortOrder:    sort_order,
        stripeStatus: plan_status,
        userType:     user_type ? Number(user_type) : undefined,
      });

      const userTypeLabel = (type: number): string => {
        if (type === 2) return 'Agency';
        if (type === 3) return 'Seller';
        if (type === 4) return 'Organization';
        return 'Admin';
      };

      const escapeCell = (val: unknown): string =>
        `"${String(val ?? '').replace(/"/g, '""')}"`;

      const headers = ['Name', 'Email', 'Contact No', 'Company Name', 'User Type', 'Plan Status', 'Created At', 'Updated At'];
      const rows = data.map(u => [
        u.name          ?? '',
        u.email         ?? '',
        u.contact_no    ?? '',
        u.company_name  ?? '',
        userTypeLabel(u.user_type),
        u.stripe_status ?? '',
        u.created_at ? new Date(u.created_at * 1000).toISOString().split('T')[0] : '',
        u.updated_at ? new Date(u.updated_at * 1000).toISOString().split('T')[0] : '',
      ]);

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
      const message = err instanceof Error ? err.message : 'Something went wrong on add user';
      if (message === 'Email address already exists.') {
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
      const message = err instanceof Error ? err.message : 'Something went wrong on update user';
      if (message === 'User not found') {
        notFound(res, message);
      } else if (message.startsWith('Invalid status')) {
        badRequest(res, message);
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
      const message = err instanceof Error ? err.message : 'Something went wrong on delete user';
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
      const message = err instanceof Error ? err.message : 'Something went wrong on profile update';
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
      const message = err instanceof Error ? err.message : 'Something went wrong on password change';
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
      const message = err instanceof Error ? err.message : 'Something went wrong on switch user';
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
      const { search } = req.query as { search?: string };
      const data = await userManagementService.getAllSubUsers(userId, search);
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
      const message = err instanceof Error ? err.message : 'Something went wrong on switch sub user';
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
      const message = err instanceof Error ? err.message : 'Something went wrong on create client';
      if (message === 'Email address already exists.') {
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
      const message = err instanceof Error ? err.message : 'Something went wrong on update client';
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
      const message = err instanceof Error ? err.message : 'Something went wrong on client login';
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
      const message = err instanceof Error ? err.message : 'Something went wrong on delete client';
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
      const message = err instanceof Error ? err.message : 'Something went wrong on client invitation';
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
