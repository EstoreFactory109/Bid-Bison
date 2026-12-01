/**
 * change-undo.controller.ts
 *
 * HTTP for the History page. Thin: every decision lives in change-undo.service.ts.
 *
 * A refused undo is a 400 whose message is written for the seller ("This was changed again
 * later…") — the page shows it as-is.
 */

import { historyActivityService } from '../services/history-activity.service.js';
import { autopilotSchemaBackfillService } from '../services/user-db-migration.service.js';
import type { Request, Response } from 'express';
import { userRepository } from '../repositories/user.repository.js';
import { changeUndoService, UndoRefused } from '../services/change-undo.service.js';
import type { HistoryWho } from '../repositories/change-event.repository.js';
import { logger } from '../utils/logger.js';
import { clientErrorMessage } from '../utils/client-error.util.js';
import { isHistoryKind } from '../utils/history-kind.util.js';

async function tenantDb(req: Request): Promise<string> {
  const user = await userRepository.findById(Number(req.user!.id));
  if (!user?.db_name) throw new UndoRefused('No data is available for this account yet.');
  await historyReady(user.db_name);
  return user.db_name;
}

/**
 * Brings this account's History up to date before it is read: the table's latest columns,
 * the import from the old automation log, and the ids that make imported changes undoable.
 *
 * The boot-time sweep does the same for every account, but it runs last in a long chain of
 * all-account backfills and can take a long time to reach a given account after a restart —
 * meanwhile the seller would see stale, look-only History. Once per account per process,
 * shared with that sweep (`ensureOnceForTenant`), so once the sweep has reached an account
 * its History requests skip this entirely. Never fails the page: on error the next request
 * retries.
 */
async function historyReady(dbName: string): Promise<void> {
  await autopilotSchemaBackfillService.ensureOnceForTenant(dbName).catch((err: unknown) => {
    logger.warn(`history: could not bring History up to date for ${dbName} - ${(err as Error).message}`);
  });
}

function fail(res: Response, err: unknown, where: string): void {
  const message = clientErrorMessage(err);
  const forSeller = err instanceof UndoRefused || /amazon did not/i.test(message);
  if (!forSeller) logger.error(`history: ${where} failed - ${message}`);
  res.status(forSeller ? 400 : 500).json({
    success: false,
    message: forSeller ? message : 'Something went wrong. Please try again.',
    data: null,
  });
}

const WHO: HistoryWho[] = ['all', 'you', 'auto', 'autopilot', 'outside'];

export const changeUndoController = {
  async list(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      if (!marketplaceId) throw new UndoRefused('marketplace_id is required.');
      const whoRaw = String(req.query['who'] ?? 'all') as HistoryWho;
      const sinceRaw = Number(req.query['since']);
      const untilRaw = Number(req.query['until']);
      const ruleRaw = Number(req.query['rule_id']);
      const data = await changeUndoService.list(await tenantDb(req), {
        marketplaceId,
        who: WHO.includes(whoRaw) ? whoRaw : 'all',
        since: Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : null,
        until: Number.isFinite(untilRaw) && untilRaw > 0 ? Math.floor(untilRaw) : null,
        ruleId: Number.isInteger(ruleRaw) && ruleRaw > 0 ? ruleRaw : null,
        search: String(req.query['q'] ?? ''),
        page: Number(req.query['page'] ?? 1),
        order: req.query['order'] === 'oldest' ? 'oldest' : 'newest',
        kind: isHistoryKind(req.query['kind']) ? req.query['kind'] : null,
      });
      res.json({ success: true, message: 'OK', data });
    } catch (err) {
      fail(res, err, 'list');
    }
  },

  // GET /history/activity — what Bid Bison did on the account (shown when there are no changes).
  async activity(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      if (!marketplaceId) throw new UndoRefused('marketplace_id is required.');
      const sinceRaw = Number(req.query['since']);
      const untilRaw = Number(req.query['until']);
      const data = await historyActivityService.list(await tenantDb(req), {
        marketplaceId,
        since: Number.isFinite(sinceRaw) && sinceRaw > 0 ? Math.floor(sinceRaw) : null,
        until: Number.isFinite(untilRaw) && untilRaw > 0 ? Math.floor(untilRaw) : null,
      });
      res.json({ success: true, message: 'OK', data });
    } catch (err) {
      fail(res, err, 'activity');
    }
  },

  // GET /history/group — "View older changes" for one thing and kind.
  async group(req: Request, res: Response): Promise<void> {
    try {
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      const entityType = String(req.query['entity_type'] ?? '');
      const entityId = String(req.query['entity_id'] ?? '');
      const field = String(req.query['field'] ?? '');
      if (!marketplaceId || !entityType || !entityId || !field) throw new UndoRefused('That change was not found.');
      const data = await changeUndoService.group(await tenantDb(req), { marketplaceId, entityType, entityId, field });
      res.json({ success: true, message: 'OK', data });
    } catch (err) {
      fail(res, err, 'group');
    }
  },

  async undo(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) throw new UndoRefused('That change was not found.');
      const marketplaceId = String(req.body?.marketplace_id ?? '');
      if (!marketplaceId) throw new UndoRefused('marketplace_id is required.');
      // Always one step back: the value just before this change.
      const data = await changeUndoService.undo(await tenantDb(req), String(req.user!.id), marketplaceId, id);
      res.json({ success: true, message: data.message, data });
    } catch (err) {
      fail(res, err, 'undo');
    }
  },
};
