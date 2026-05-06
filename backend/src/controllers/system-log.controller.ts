import type { Request, Response } from 'express';
import { userRepository } from '../repositories/user.repository.js';
import { systemLogService } from '../services/system-log.service.js';

async function getUserDbName(userId: string): Promise<string | null> {
  const user = await userRepository.findById(userId);
  return user?.db_name ?? null;
}

export const systemLogController = {
  // GET /api/v1/user/central-log-system
  async centralLogSystem(req: Request, res: Response): Promise<void> {
    try {
      const dbName = await getUserDbName(req.user!.id);
      if (!dbName) {
        res.status(400).json({ message: 'User database not configured.' });
        return;
      }

      const data = await systemLogService.getCentralLogs(
        dbName,
        req.query as Record<string, string | undefined>,
      );
      res.status(200).json(data);
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on get Central Logs System' });
    }
  },

  // GET /api/v1/user/system-error-log
  async userSystemLog(req: Request, res: Response): Promise<void> {
    try {
      const dbName = await getUserDbName(req.user!.id);
      if (!dbName) {
        res.status(400).json({ message: 'User database not configured.' });
        return;
      }

      const data = await systemLogService.getSystemErrorLogs(
        dbName,
        req.query as Record<string, string | undefined>,
      );
      res.status(200).json(data);
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on get apps' });
    }
  },

  // GET /api/v1/user/data-scheduler
  async dataScheduler(req: Request, res: Response): Promise<void> {
    try {
      const dbName = await getUserDbName(req.user!.id);
      if (!dbName) {
        res.status(400).json({ message: 'User database not configured.' });
        return;
      }

      const data = await systemLogService.getDataScheduler(
        dbName,
        req.query as Record<string, string | undefined>,
      );
      res.status(200).json(data);
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on get apps' });
    }
  },

  // GET /api/v1/event-name-list
  async eventNameList(req: Request, res: Response): Promise<void> {
    try {
      const dbName = await getUserDbName(req.user!.id);
      if (!dbName) {
        res.status(400).json({ message: 'User database not configured.' });
        return;
      }

      const data = await systemLogService.getEventNameList(dbName);
      res.status(200).json(data);
    } catch (err) {
      res.status(500).json({ message: 'Something went wrong on get apps' });
    }
  },
};
