import type { Request, Response } from 'express';
import { userSettingService } from '../services/user-setting.service.js';
import { logger } from '../utils/logger.js';
import { clientErrorMessage } from '../utils/client-error.util.js';

export const userSettingController = {
  // GET /api/v1/user-credentials?credential_type=SP-API|Advertising-API
  async getUserCredentials(req: Request, res: Response): Promise<void> {
    try {
      const credentialType = req.query['credential_type'] as string | undefined;
      const data = await userSettingService.getUserCredentials(req.user!.id, credentialType, {
        withSync: req.query['with_sync'] === '1',
      });
      // Return { list, app_config } directly — the frontend reads response.data.list
      // and response.data.app_config without an extra nesting level.
      res.status(200).json(data);
    } catch (err) {
      // The response below deliberately says nothing specific, so without this line the
      // endpoint fails completely silently: no terminal output, no reason in the body,
      // and every data page in the app breaks with nothing to go on.
      logger.error(`getUserCredentials: failed for user ${req.user?.id}`, {
        error: err instanceof Error ? err.message : String(err),
      });
      res.status(500).json({ success: false, message: 'Something went wrong on get apps' });
    }
  },

  // POST /api/v1/user-credential/generate-refresh-token
  async generateRefreshToken(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as {
        spapi_oauth_code?:    string;
        selling_partner_id?:  string;
        seller_name?:         string;
        marketplace_id?:      string;
        other_marketplace_ids?: string[];
      };

      if (!body.spapi_oauth_code || !body.marketplace_id) {
        res.status(400).json({ success: false, message: 'spapi_oauth_code and marketplace_id are required' });
        return;
      }

      await userSettingService.generateRefreshToken(req.user!.id, {
        spapi_oauth_code:     body.spapi_oauth_code,
        selling_partner_id:   body.selling_partner_id,
        seller_name:          body.seller_name,
        marketplace_id:       body.marketplace_id,
        other_marketplace_ids: body.other_marketplace_ids ?? [],
      });

      res.status(200).json({ success: true, message: 'User Credentials Added' });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong on add user credentials');
      logger.error(`generateRefreshToken: failed for user ${req.user?.id}`, { error: msg });
      // A refused reconnect (different seller account) is the seller's to fix, not a server fault.
      const status = /already|different Amazon seller|did not say which/.test(msg) ? 400 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/user-credential/update-sp-credential
  async updateSpCredential(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as {
        region?:               string;
        other_marketplace_ids?: string[];
      };

      if (!body.region || !body.other_marketplace_ids?.length) {
        res.status(400).json({ success: false, message: 'region and other_marketplace_ids are required' });
        return;
      }

      await userSettingService.updateSpCredential(req.user!.id, {
        region:               body.region,
        other_marketplace_ids: body.other_marketplace_ids,
      });

      res.status(200).json({ success: true, message: 'User Credentials Added' });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong on update user credentials');
      logger.error(`updateSpCredential: failed for user ${req.user?.id}`, { error: msg });
      const status = msg.includes('already') ? 400 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/user-credential/generate-refresh-ad-token
  async generateAdRefreshToken(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as {
        ad_code?:       string;
        marketplace_id?: string;
        seller_name?:   string;
      };

      if (!body.ad_code || !body.marketplace_id) {
        res.status(400).json({ success: false, message: 'ad_code and marketplace_id are required' });
        return;
      }

      const profiles = await userSettingService.generateAdRefreshToken(req.user!.id, {
        ad_code:        body.ad_code,
        marketplace_id: body.marketplace_id,
        seller_name:    body.seller_name,
      });

      res.status(200).json({ success: true, message: 'Advertising Profile Data', data: profiles });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong on add user advertising credentials');
      logger.error(`generateAdRefreshToken: failed for user ${req.user?.id}`, { error: msg });
      res.status(500).json({ success: false, message: msg });
    }
  },

  // DELETE /api/v1/user-credential/:id
  async deleteCredential(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      if (!id || isNaN(id)) {
        res.status(400).json({ success: false, message: 'Valid credential id is required' });
        return;
      }
      await userSettingService.deleteCredential(req.user!.id, id);
      res.status(200).json({ success: true, message: 'Account removed successfully' });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong');
      logger.error(`deleteCredential: failed for user ${req.user?.id}`, { error: msg });
      res.status(500).json({ success: false, message: msg });
    }
  },

  // POST /api/v1/user-credential/save-ad-profile
  async saveAdProfile(req: Request, res: Response): Promise<void> {
    try {
      const body = req.body as { ad_profile_ids?: (string | number)[] };

      if (!body.ad_profile_ids?.length) {
        res.status(400).json({ success: false, message: 'ad_profile_ids is required' });
        return;
      }

      await userSettingService.saveAdProfile(req.user!.id, body.ad_profile_ids);
      res.status(200).json({ success: true, message: 'Ad Profile Id has been Added' });
    } catch (err) {
      const msg = clientErrorMessage(err, 'Something went wrong on add advertising profile id');
      logger.error(`saveAdProfile: failed for user ${req.user?.id}`, { error: msg });
      const status = /already|allowed|not found|different advertising profile/.test(msg) ? 400 : 500;
      res.status(status).json({ success: false, message: msg });
    }
  },
};
