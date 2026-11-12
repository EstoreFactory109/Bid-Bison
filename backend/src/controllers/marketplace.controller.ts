import type { Request, Response } from 'express';
import { userRepository } from '../repositories/user.repository.js';
import { marketplaceService } from '../services/marketplace.service.js';
import { describeError } from '../utils/error-cause.util.js';
import { clientErrorMessage } from '../utils/client-error.util.js';

export const marketplaceController = {
  // GET /api/v1/marketplaces/get-marketplace-by-credential
  async getByCredential(req: Request, res: Response): Promise<void> {
    try {
      const user = await userRepository.findById(req.user!.id);
      if (!user?.db_name) {
        res.status(400).json({ message: 'User database configuration not found. Please re-login.' });
        return;
      }

      const { credential_type } = req.query as { credential_type?: string };
      const data = await marketplaceService.getByCredential(user.db_name, credential_type);
      res.status(200).json(data);
    } catch (err) {
      const msg = clientErrorMessage(err);
      // describeError, not err.message: a Drizzle failure puts the SQL in the
      // message and the real driver error in `cause`, so the message alone reads
      // the same whether a column was missing, the table was absent or the pool
      // had run dry.
      console.error('[marketplace] getByCredential failed:', describeError(err));
      res.status(500).json({ message: `Failed to load marketplace credentials: ${msg}` });
    }
  },

  // GET /api/v1/marketplaces/get-marketplace-by-region
  getByRegion(_req: Request, res: Response): void {
    try {
      const data = marketplaceService.getByRegion();
      res.status(200).json(data);
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on get marketplace' });
    }
  },
};
