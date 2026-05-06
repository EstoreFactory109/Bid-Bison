import type { Request, Response } from 'express';
import { userManagementService } from '../services/user-management.service.js';

export const userController = {
  // GET /api/v1/user
  async listUsers(req: Request, res: Response): Promise<void> {
    try {
      const { page, per_page, search } = req.query as Record<string, string | undefined>;
      const data = await userManagementService.listUsers({
        page:     page     ? Number(page)     : undefined,
        pageSize: per_page ? Number(per_page) : undefined,
        search,
      });
      res.status(200).json(data);
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on get user list' });
    }
  },

  // POST /api/v1/user/check-email
  async checkEmail(req: Request, res: Response): Promise<void> {
    try {
      const { email } = req.body as { email?: string };
      if (!email) {
        res.status(400).json({ message: 'email is required' });
        return;
      }
      const result = await userManagementService.checkEmail(email);
      res.status(200).json(result);
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on user email check' });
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
      };

      if (!body.name || !body.email || !body.password) {
        res.status(400).json({ message: 'name, email, and password are required' });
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
      });

      res.status(200).json(user);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong on add user';
      if (message === 'Email address already exists.') {
        res.status(409).json({ message });
      } else {
        res.status(500).json({ message });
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
        user_type?: string;
        seller_name?: string;
        company_name?: string;
        seller_id?: string;
      };

      const user = await userManagementService.updateUser(id, body);
      res.status(200).json(user);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong on update user';
      if (message === 'User not found') {
        res.status(404).json({ message });
      } else {
        res.status(500).json({ message });
      }
    }
  },

  // DELETE /api/v1/user/:id
  async deleteUser(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      await userManagementService.deleteUser(id);
      res.status(200).json({ message: 'User Deleted.' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong on delete user';
      if (message === 'User not found') {
        res.status(404).json({ message });
      } else {
        res.status(500).json({ message });
      }
    }
  },

  // PUT /api/v1/user/default-marketplace
  async setDefaultMarketplace(req: Request, res: Response): Promise<void> {
    try {
      const userId      = req.user!.id;
      const { marketplace_id } = req.body as { marketplace_id?: string };

      if (!marketplace_id) {
        res.status(400).json({ message: 'marketplace_id is required' });
        return;
      }

      const result = await userManagementService.setDefaultMarketplace(userId, marketplace_id);
      res.status(200).json(result);
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on user default marketplace' });
    }
  },

  // GET /api/v1/user/switch-user/:id
  async switchUser(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      const result  = await userManagementService.switchUser(id);
      res.status(200).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong on switch user';
      if (message === 'User not found') {
        res.status(404).json({ message });
      } else {
        res.status(500).json({ message });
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
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on get sub user list' });
    }
  },

  // GET /api/v1/user/switch-sub-user/:id
  async switchSubUser(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      const { parent_user_id } = req.query as { parent_user_id?: string };

      if (!parent_user_id) {
        res.status(400).json({ message: 'parent_user_id is required' });
        return;
      }

      const result = await userManagementService.switchSubUser(id, parent_user_id);
      res.status(200).json(result);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong on switch sub user';
      if (message === 'User not found' || message === 'Sub-user not found' || message === 'Parent user not found') {
        res.status(404).json({ message });
      } else {
        res.status(500).json({ message });
      }
    }
  },

  // GET /api/v1/user/client-invitation-mail/:id
  async sendClientInvitationMail(req: Request, res: Response): Promise<void> {
    try {
      const { id } = req.params as { id: string };
      await userManagementService.sendClientInvitationMail(id);
      res.status(200).json({ message: 'Client invitation mail send successfully.' });
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Something went wrong on client invitation';
      if (message === 'User not found') {
        res.status(404).json({ message });
      } else {
        res.status(500).json({ message });
      }
    }
  },

  // GET /api/v1/user/get-all-seller
  async getAllSellers(_req: Request, res: Response): Promise<void> {
    try {
      const data = await userManagementService.getAllSellers();
      res.status(200).json(data);
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on get all seller list' });
    }
  },
};
