import type { Request, Response } from 'express';
import { DriveConnectError, googleDriveConnectionService } from '../services/google-drive-connection.service.js';
import { clientErrorMessage } from '../utils/client-error.util.js';
import { logger } from '../utils/logger.js';

/** Admin panel: connect Google Drive for the weekly-email copies. */

function fail(res: Response, err: unknown, fallback: string, what: string, correlationId?: string): void {
  if (err instanceof DriveConnectError) {
    res.status(400).json({ message: err.message });
    return;
  }
  logger.error(`google-drive: ${what} failed`, { error: String(err) }, correlationId);
  res.status(500).json({ message: clientErrorMessage(err, fallback) });
}

export const googleDriveController = {
  // GET /admin/google-drive
  async status(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await googleDriveConnectionService.status() });
    } catch (err) {
      fail(res, err, 'Could not read the Google Drive connection', 'status', req.correlationId);
    }
  },

  // POST /admin/google-drive/connect-url
  async connectUrl(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: { url: googleDriveConnectionService.connectUrl(req.user!.id) } });
    } catch (err) {
      fail(res, err, 'Could not start the Google sign-in', 'connect-url', req.correlationId);
    }
  },

  // POST /admin/google-drive/callback { code, state }
  async callback(req: Request, res: Response): Promise<void> {
    const { code, state } = (req.body ?? {}) as { code?: unknown; state?: unknown };
    if (typeof code !== 'string' || !code || typeof state !== 'string' || !state) {
      res.status(400).json({ message: 'code and state are required' });
      return;
    }
    try {
      res.json({ data: await googleDriveConnectionService.complete(req.user!.id, code, state) });
    } catch (err) {
      fail(res, err, 'Could not connect Google Drive', 'callback', req.correlationId);
    }
  },

  // POST /admin/google-drive/test
  async test(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: await googleDriveConnectionService.test() });
    } catch (err) {
      fail(res, err, 'The test upload to Google Drive failed', 'test', req.correlationId);
    }
  },

  // GET /admin/google-drive/folder
  async folder(req: Request, res: Response): Promise<void> {
    try {
      res.json({ data: { folder_url: await googleDriveConnectionService.folderUrl() } });
    } catch (err) {
      fail(res, err, 'Could not open the Google Drive folder', 'folder', req.correlationId);
    }
  },

  // DELETE /admin/google-drive
  async disconnect(req: Request, res: Response): Promise<void> {
    try {
      await googleDriveConnectionService.disconnect(req.user!.id);
      res.json({ data: { disconnected: true } });
    } catch (err) {
      fail(res, err, 'Could not disconnect Google Drive', 'disconnect', req.correlationId);
    }
  },
};
