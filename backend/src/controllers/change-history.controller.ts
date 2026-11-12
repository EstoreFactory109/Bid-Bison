/**
 * change-history.controller.ts
 *
 * HTTP for the change-history screen. Thin by design — every decision lives in
 * change-history.service.ts, and this file only resolves the tenant, validates the shape of
 * what came in, and maps errors to status codes.
 *
 * Undo is a POST that changes live bids on a seller's account, so it is deliberately split
 * into two calls: `preview` returns what would happen, and `undo` does it. The client shows
 * the first in a confirmation dialog, which is the only place the seller finds out that
 * "original" means the value from before automation ever ran, not from last week.
 */

import type { Request, Response } from 'express';
import { userRepository } from '../repositories/user.repository.js';
import {
  changeHistoryService,
  DAYPARTING_UNDO_DISABLES_SCHEDULE,
  undoUnavailableReason,
} from '../services/change-history.service.js';
import {
  HISTORY_FEATURES,
  changeHistoryRepository,
  type HistoryFeature,
} from '../repositories/change-history.repository.js';
import { logger } from '../utils/logger.js';
import { clientErrorMessage } from '../utils/client-error.util.js';

async function tenantDb(req: Request): Promise<string> {
  const user = await userRepository.findById(Number(req.user!.id));
  if (!user?.db_name) throw new Error('No data is available for this account yet.');
  return user.db_name;
}

function fail(res: Response, err: unknown, where: string): void {
  const message = clientErrorMessage(err);
  const client = /required|not found|no data|different marketplace|unknown/i.test(message);
  if (!client) logger.error(`change-history: ${where} failed - ${message}`);
  res.status(client ? 400 : 500).json({
    success: false,
    message: client ? message : 'Something went wrong. Please try again.',
    data: null,
  });
}

function featureOf(raw: unknown): HistoryFeature {
  const f = String(raw ?? 'bid');
  if (!HISTORY_FEATURES.includes(f as HistoryFeature)) {
    throw new Error(`Unknown section "${f}".`);
  }
  return f as HistoryFeature;
}

export const changeHistoryController = {
  /** One week of history for one tab, plus how many weeks exist to page through. */
  async getHistory(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      if (!marketplaceId) throw new Error('marketplace_id is required.');
      const feature = featureOf(req.query['feature']);
      const page = Math.max(1, Number(req.query['page'] ?? 1) || 1);

      const dbName = await tenantDb(req);
      const data = await changeHistoryService.getHistory(dbName, marketplaceId, feature, page);
      res.status(200).json({
        success: true,
        message: 'History fetched.',
        data: {
          ...data,
          page,
          // So the tab can disable Undo with a reason instead of offering a button that
          // would come back "0 of 340 restorable".
          undo_unavailable_reason: undoUnavailableReason(feature),
          // The client cannot know this and must not guess: while the flag is off, an
          // undone day-parting week needs the schedule stopped by hand or the next hour
          // puts the bids back.
          dayparting_undo_stops_schedule: DAYPARTING_UNDO_DISABLES_SCHEDULE,
        },
      });
    } catch (err) {
      fail(res, err, 'getHistory');
    }
  },

  /** Advertising performance before automation started, against the same span after. */
  async getPerformance(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      if (!marketplaceId) throw new Error('marketplace_id is required.');
      const dbName = await tenantDb(req);
      const data = await changeHistoryService.getPerformance(dbName, marketplaceId);
      res.status(200).json({ success: true, message: 'Performance fetched.', data });
    } catch (err) {
      fail(res, err, 'getPerformance');
    }
  },

  /** What Undo would do. Read-only — nothing reaches Amazon from this endpoint. */
  async previewUndo(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      if (!Number.isFinite(id) || id <= 0) throw new Error('A valid history id is required.');
      const dbName = await tenantDb(req);
      const data = await changeHistoryService.previewUndo(dbName, id);
      if (!data) throw new Error('That history entry was not found.');
      res.status(200).json({
        success: true,
        message: 'Preview ready.',
        data: { ...data, dayparting_undo_stops_schedule: DAYPARTING_UNDO_DISABLES_SCHEDULE },
      });
    } catch (err) {
      fail(res, err, 'previewUndo');
    }
  },

  /** Restores a week's entities to the values they had before automation first touched them. */
  async undo(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      if (!Number.isFinite(id) || id <= 0) throw new Error('A valid history id is required.');
      const marketplaceId = String(req.body?.['marketplace_id'] ?? '');
      if (!marketplaceId) throw new Error('marketplace_id is required.');

      const dbName = await tenantDb(req);
      const data = await changeHistoryService.undo(dbName, marketplaceId, id);
      res.status(200).json({ success: true, message: data.message, data });
    } catch (err) {
      fail(res, err, 'undo');
    }
  },

  /**
   * Rebuilds this account's summaries on demand.
   *
   * Exists because the nightly sweep is the only other writer, so an account enabling the
   * feature today would otherwise see an empty screen until tomorrow morning.
   */
  async rebuild(req: Request, res: Response): Promise<void> {
    try {
      const dbName = await tenantDb(req);
      const written = await changeHistoryService.rollupForTenant(dbName);
      res.status(200).json({ success: true, message: `Rebuilt ${written} week(s).`, data: { written } });
    } catch (err) {
      fail(res, err, 'rebuild');
    }
  },

  /**
   * The ids the "Details" link needs to open the right log modal on the feature's own page.
   *
   * The history screen knows a summary id; the log modals are keyed by rule and date range.
   * Translating here keeps that mapping on the server, where the summary's own columns
   * already hold it, rather than asking the client to reconstruct it from a week label.
   */
  async getDetailTarget(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      if (!Number.isFinite(id) || id <= 0) throw new Error('A valid history id is required.');
      const dbName = await tenantDb(req);
      const summary = await changeHistoryRepository.getSummaryById(dbName, id);
      if (!summary) throw new Error('That history entry was not found.');
      res.status(200).json({
        success: true,
        message: 'Target resolved.',
        data: {
          feature: summary.feature,
          scope_id: summary.scope_id,
          scope_name: summary.scope_name,
          marketplace_id: summary.marketplace_id,
          start_date: summary.week_start,
          end_date: new Date(new Date(`${summary.week_start}T00:00:00Z`).getTime() + 6 * 86_400_000)
            .toISOString().slice(0, 10),
        },
      });
    } catch (err) {
      fail(res, err, 'getDetailTarget');
    }
  },
};
