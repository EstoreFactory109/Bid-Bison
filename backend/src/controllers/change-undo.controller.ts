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
import { changeUndoService, UndoRefused, type UndoChoice } from '../services/change-undo.service.js';
import type { HistoryWho } from '../repositories/change-event.repository.js';
import { logger } from '../utils/logger.js';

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
 * meanwhile the seller would see stale, look-only History. Once per account per process;
 * concurrent requests share one run. Never fails the page: on error the next request retries.
 */
const historyReadyRuns = new Map<string, Promise<void>>();
async function historyReady(dbName: string): Promise<void> {
  let run = historyReadyRuns.get(dbName);
  if (!run) {
    run = autopilotSchemaBackfillService.ensureForTenant(dbName).catch((err: unknown) => {
      historyReadyRuns.delete(dbName);
      logger.warn(`history: could not bring History up to date for ${dbName} - ${(err as Error).message}`);
    });
    historyReadyRuns.set(dbName, run);
  }
  await run;
}

function fail(res: Response, err: unknown, where: string): void {
  const message = err instanceof Error ? err.message : String(err);
  const forSeller = err instanceof UndoRefused || /amazon did not/i.test(message);
  if (!forSeller) logger.error(`history: ${where} failed - ${message}`);
  res.status(forSeller ? 400 : 500).json({
    success: false,
    message: forSeller ? message : 'Something went wrong. Please try again.',
    data: null,
  });
}

const WHO: HistoryWho[] = ['all', 'you', 'auto', 'autopilot'];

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

  async undoOptions(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      const marketplaceId = String(req.query['marketplace_id'] ?? '');
      if (!Number.isInteger(id) || id <= 0 || !marketplaceId) throw new UndoRefused('That change was not found.');
      const data = await changeUndoService.undoOptions(await tenantDb(req), marketplaceId, id);
      res.json({ success: true, message: 'OK', data });
    } catch (err) {
      fail(res, err, 'undo-options');
    }
  },

  async undo(req: Request, res: Response): Promise<void> {
    try {
      const id = Number(req.params['id']);
      if (!Number.isInteger(id) || id <= 0) throw new UndoRefused('That change was not found.');
      const marketplaceId = String(req.body?.marketplace_id ?? '');
      if (!marketplaceId) throw new UndoRefused('marketplace_id is required.');
      const mode = String(req.body?.mode ?? 'last');
      const choice: UndoChoice = {
        mode: mode === 'first' || mode === 'custom' ? mode : 'last',
        ...(req.body?.value !== undefined ? { value: Number(req.body.value) } : {}),
      };
      const data = await changeUndoService.undo(await tenantDb(req), String(req.user!.id), marketplaceId, id, choice);
      res.json({ success: true, message: data.message, data });
    } catch (err) {
      fail(res, err, 'undo');
    }
  },
};
