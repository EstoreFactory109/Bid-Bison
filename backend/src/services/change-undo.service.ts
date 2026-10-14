/**
 * change-undo.service.ts
 *
 * The History page: every change to a seller's ads, newest first, and an Undo for one change
 * at a time — like Google Ads' change history.
 *
 * WHAT UNDO MEANS HERE. One step back: the value this thing had just before THIS change.
 * Not the Autopilot History tab's "back to before automation" — that one is still there.
 *
 * WHEN UNDO IS REFUSED. Only ever with a reason a seller can read:
 *   - the change was already undone;
 *   - something changed the same thing again later (undoing the older one would quietly
 *     overwrite the newer one — undo the newer one first);
 *   - the last sync saw a different value than this change left (someone changed it outside
 *     Bid Bison, and we will not overwrite that);
 *   - Amazon does not allow it (removed / archived things cannot come back);
 *   - it is a kind of change that is managed somewhere else (stock rules, schedules).
 *
 * AN UNDO IS ITSELF A CHANGE. It is written as a new History row (source "you", values
 * swapped, `undo_of_id` set) and the original is stamped undone. So the undo can be undone.
 *
 * UNITS: bids and budgets are the marketplace's own currency throughout.
 */

import { AmazonAdvertisingClient } from '../lib/amazon-advertising.client.js';
import { getTenantPool } from '../lib/tenant-db.js';
import {
  changeEventRepository,
  timelineKey,
  type ChangeEventRow,
  type HistoryWho,
} from '../repositories/change-event.repository.js';
import type { UndoCandidate } from '../repositories/change-history.repository.js';
import { advertisingRepository } from '../repositories/advertising.repository.js';
import { autopilotRepository } from '../repositories/autopilot.repository.js';
import { routeKey, sendRestore } from './change-history.service.js';
import { changeEventService, acceptedIds, type ChangeEventInput } from './change-event.service.js';
import { currencySymbolFor } from '../utils/marketplace.data.js';
import { getBidLimits } from '../utils/bid-limits.util.js';
import { logger } from '../utils/logger.js';

export const HISTORY_PAGE_SIZE = 50;

/**
 * Which value an undo puts back, for bids and budgets:
 *   last    the value just before THIS change (the default, one step back);
 *   first   the very first value we know of, before any change at all;
 *   custom  a number the seller types.
 * Everything else (on/off, added, blocked) only has one way back, so it is always `last`.
 */
export type UndoMode = 'last' | 'first' | 'custom';
export interface UndoChoice { mode: UndoMode; value?: number }

export interface UndoOptions {
  /** Whether this change offers the three choices at all (bids and budgets only). */
  choosable: boolean;
  field: string;
  current: string | null;
  last: string | null;
  first: string | null;
  /** Unix seconds the first value dates from. */
  first_at: number | null;
  min: number | null;
  decimals: number;
  currency: string;
}

/** Highest bid / budget a typed value may be: a guard against a slipped extra zero. */
const MAX_TYPED = { bid: 1000, budget: 1_000_000 } as const;

/**
 * The value an undo will send, or a refusal the seller can read. Pure, for the tests.
 */
export function resolveUndoValue(
  row: Pick<ChangeEventRow, 'field' | 'old_value'>,
  choice: UndoChoice,
  first: string | null,
  limits: { min: number | null; decimals: number },
): string {
  if (row.field !== 'bid' && row.field !== 'budget') return String(row.old_value);
  if (choice.mode === 'first') {
    if (first == null) throw new UndoRefused('We do not know its first value.');
    return first;
  }
  if (choice.mode === 'custom') {
    const n = Number(choice.value);
    const what = row.field;
    if (!Number.isFinite(n) || n <= 0) throw new UndoRefused(`Please type a ${what} bigger than 0.`);
    const min = row.field === 'bid' ? (limits.min ?? 0.02) : 1;
    if (n < min) throw new UndoRefused(`The ${what} cannot be lower than ${min}.`);
    if (n > MAX_TYPED[row.field]) throw new UndoRefused(`That ${what} looks too big. Please check it.`);
    const f = 10 ** limits.decimals;
    return String(Math.round(n * f) / f);
  }
  return String(row.old_value);
}

/**
 * A sync newer than the change by at least this much, showing a different value, means the
 * value was changed somewhere else. The slack covers a sync that was already running when
 * the change was made and wrote the value it had read a moment earlier.
 */
const SYNC_SLACK_SECONDS = 15 * 60;

export interface HistoryItem extends ChangeEventRow {
  can_undo: boolean;
  cant_undo_reason: string | null;
}

export interface HistoryPage {
  items: HistoryItem[];
  has_more: boolean;
  page: number;
  currency: string;
}

// ─── the rules ───────────────────────────────────────────────────────────────

const UNDOABLE_FIELDS: Record<string, string[]> = {
  keyword:          ['bid', 'state', 'created'],
  target:           ['bid', 'state', 'created'],
  campaign:         ['budget', 'state'],
  ad_group:         ['bid', 'state'],
  portfolio:        ['budget'],
  product_ad:       ['state'],
  negative_keyword: ['created'],
  negative_target:  ['created'],
};

/**
 * Why this change cannot be undone, in the seller's words — or null when it can.
 *
 * Pure and exported for the tests. `latestId` is the newest change to the same thing and
 * field (see changeEventRepository.latestIds).
 */
export function cantUndoReason(row: ChangeEventRow, latestId: number | undefined): string | null {
  if (row.status === 'undone') return 'Already undone.';
  if (row.source === 'stock_guard') {
    return 'Bid Bison switches this back on by itself when your stock comes back.';
  }
  if (row.source === 'old_record' || !row.entity_id) {
    return row.field === 'created'
      ? "Amazon's id for this wasn't recorded when it was added, so it can't be undone here. You can pause it on the Keywords page."
      : 'This is an old record from before History was kept. It can only be looked at.';
  }
  if (row.entity_type === 'schedule') {
    return 'Turn schedules on or off on the Day Parting page.';
  }
  if (row.entity_type === 'strategy') {
    return 'Use "Change strategy" on the AI Strategies page to switch it back.';
  }
  if (row.field === 'removed' || row.old_value?.toUpperCase() === 'ARCHIVED' || row.new_value?.toUpperCase() === 'ARCHIVED') {
    return "Amazon doesn't let removed things come back. You can add it again instead.";
  }
  if (!(UNDOABLE_FIELDS[row.entity_type] ?? []).includes(row.field)) {
    return 'This kind of change cannot be undone here.';
  }
  if (row.field !== 'created' && row.old_value == null) {
    return "We don't know what it was before, so we can't put it back.";
  }
  if (row.ad_type === 'SB' && row.entity_type === 'ad_group') {
    return 'This kind of change cannot be undone here.';
  }
  if (latestId != null && latestId !== row.id) {
    return 'This was changed again later. Undo the newer change first.';
  }
  return null;
}

// ─── list ────────────────────────────────────────────────────────────────────

export const changeUndoService = {
  async list(
    dbName: string,
    q: { marketplaceId: string; who: HistoryWho; since: number | null; until?: number | null; ruleId?: number | null; search: string; page: number },
  ): Promise<HistoryPage> {
    const page = Math.max(1, Math.floor(q.page) || 1);
    // Autopilot works through ordinary rules, so its changes are stored as source "rule";
    // they are told apart by whether Autopilot owns the rule.
    const owned = await autopilotRepository.listOwnMasterIds(dbName, q.marketplaceId).catch(() => new Set<number>());
    const { rows, hasMore } = await changeEventRepository.list(dbName, {
      autopilotRuleIds: [...owned],
      marketplaceId: q.marketplaceId, who: q.who, since: q.since, until: q.until ?? null, ruleId: q.ruleId ?? null,
      search: q.search.trim().slice(0, 100),
      page, pageSize: HISTORY_PAGE_SIZE,
    });

    const [latest, rules, campaigns] = await Promise.all([
      changeEventRepository.latestIds(dbName, q.marketplaceId, rows),
      changeEventRepository.ruleNames(
        dbName, rows.filter((r) => r.source !== 'you' && !r.source_name && r.source_id).map((r) => Number(r.source_id)),
      ),
      changeEventRepository.campaignNames(
        dbName, q.marketplaceId,
        rows.filter((r) => !r.campaign_name && r.campaign_id).map((r) => String(r.campaign_id)),
      ),
    ]);

    const items = rows.map((r): HistoryItem => {
      const reason = cantUndoReason(r, r.entity_id ? latest.get(timelineKey(r.entity_type, r.entity_id, r.field)) : undefined);
      const byAutopilot = (r.source === 'rule' || r.source === 'harvest') && r.source_id != null && owned.has(r.source_id);
      return {
        ...r,
        source: byAutopilot ? 'autopilot' : r.source,
        campaign_name: r.campaign_name ?? (r.campaign_id ? campaigns.get(r.campaign_id) ?? null : null),
        // A campaign row with no name of its own is labelled by its campaign's name.
        entity_label: r.entity_label
          ?? (r.entity_type === 'campaign' && r.campaign_id ? campaigns.get(r.campaign_id) ?? null : null),
        source_name: r.source_name ?? (r.source_id ? rules.get(r.source_id) ?? null : null),
        can_undo: reason == null,
        cant_undo_reason: reason,
      };
    });

    return { items, has_more: hasMore, page, currency: currencySymbolFor(q.marketplaceId) };
  },

  /** What the Undo dialog can offer for one change. */
  async undoOptions(dbName: string, marketplaceId: string, id: number): Promise<UndoOptions> {
    const row = await changeEventRepository.getById(dbName, id);
    if (!row || row.marketplace_id !== marketplaceId) throw new UndoRefused('That change was not found.');
    const limits = getBidLimits(marketplaceId);
    const currency = currencySymbolFor(marketplaceId);
    const choosable = (row.field === 'bid' || row.field === 'budget') && !!row.entity_id;
    const first = choosable
      ? await changeEventRepository.firstValue(dbName, marketplaceId, row.entity_type, String(row.entity_id), row.field as 'bid' | 'budget')
      : null;
    return {
      choosable,
      field: row.field,
      current: row.new_value,
      last: row.old_value,
      first: first?.value ?? null,
      first_at: first?.at ?? null,
      min: row.field === 'bid' ? (limits.minBid ?? 0.02) : row.field === 'budget' ? 1 : null,
      decimals: limits.decimals,
      currency,
    };
  },

  // ─── undo ──────────────────────────────────────────────────────────────────

  async undo(
    dbName: string,
    userId: string,
    marketplaceId: string,
    id: number,
    choice: UndoChoice = { mode: 'last' },
  ): Promise<{ undo_id: number | null; message: string }> {
    const row = await changeEventRepository.getById(dbName, id);
    if (!row || row.marketplace_id !== marketplaceId) throw new UndoRefused('That change was not found.');

    const latest = await changeEventRepository.latestIds(dbName, marketplaceId, [row]);
    const reason = cantUndoReason(row, latest.get(timelineKey(row.entity_type, row.entity_id ?? '', row.field)));
    if (reason) throw new UndoRefused(reason);

    const drift = await driftReason(dbName, row);
    if (drift) throw new UndoRefused(drift);

    const entityId = String(row.entity_id);
    let undoEvent: Omit<ChangeEventInput, 'marketplace_id' | 'source' | 'undo_of_id'>;

    if (row.field === 'created' && (row.entity_type === 'negative_keyword' || row.entity_type === 'negative_target')) {
      await removeNegative(dbName, userId, marketplaceId, row);
      undoEvent = { ...context(row), field: 'removed' };
    } else {
      // Adding a keyword is undone by PAUSING it: Amazon's remove is permanent, a pause is not,
      // and a paused keyword spends nothing.
      const field = row.field === 'created' ? 'state' : row.field;
      let target = row.field === 'created' ? 'PAUSED' : String(row.old_value);
      if ((field === 'bid' || field === 'budget') && choice.mode !== 'last') {
        const first = choice.mode === 'first'
          ? (await changeEventRepository.firstValue(dbName, marketplaceId, row.entity_type, entityId, field))?.value ?? null
          : null;
        const limits = getBidLimits(marketplaceId);
        target = resolveUndoValue(row, choice, first, { min: limits.minBid, decimals: limits.decimals });
      }
      if ((field === 'bid' || field === 'budget') && Math.abs(Number(target) - Number(row.new_value)) < 0.005) {
        throw new UndoRefused(`It is already ${currencySymbolFor(marketplaceId)}${Number(target).toFixed(2)}.`);
      }
      const before = row.field === 'created' ? 'ENABLED' : row.new_value;
      await sendOne(dbName, marketplaceId, row, field as 'bid' | 'budget' | 'state', target);
      await updateLocalCopy(dbName, marketplaceId, row, field, target);
      undoEvent = { ...context(row), field: field as ChangeEventInput['field'], old_value: before, new_value: target };
    }

    const undoId = await changeEventService.record(dbName, [{
      ...undoEvent, marketplace_id: marketplaceId, source: 'you', undo_of_id: row.id,
    }]);
    await changeEventRepository.markUndone(dbName, row.id, undoId);

    logger.info(`history: change ${row.id} undone (${row.entity_type} ${entityId} ${row.field}) in ${dbName}`);
    const sent = row.field === 'bid' || row.field === 'budget' ? undoEvent.new_value : undefined;
    return { undo_id: undoId, message: doneMessage(row, currencySymbolFor(marketplaceId), sent == null ? undefined : String(sent)) };
  },
};

/** An undo the seller is told "no" to, with a reason meant for them. */
export class UndoRefused extends Error {}

// ─── helpers ─────────────────────────────────────────────────────────────────

function context(row: ChangeEventRow) {
  return {
    ad_type: (row.ad_type as ChangeEventInput['ad_type']) ?? null,
    entity_type: row.entity_type as ChangeEventInput['entity_type'],
    entity_id: row.entity_id,
    entity_label: row.entity_label,
    match_type: row.match_type,
    campaign_id: row.campaign_id,
    campaign_name: row.campaign_name,
    ad_group_id: row.ad_group_id,
    ad_group_name: row.ad_group_name,
  };
}

/** The "Done!" line, in the same words the page uses. */
export function doneMessage(row: ChangeEventRow, currency: string, sentValue?: string): string {
  const money = (v: string | null): string => (v == null ? '' : `${currency}${Number(v).toFixed(2)}`);
  if (row.field === 'created') {
    return row.entity_type.startsWith('negative')
      ? 'Done! It has been removed.'
      : 'Done! It has been paused, so it will not spend anything.';
  }
  // A value the seller chose (first / typed) is "now", not "again".
  const custom = sentValue != null && Number(sentValue) !== Number(row.old_value);
  const v = money(custom ? (sentValue as string) : row.old_value);
  if (row.field === 'bid') return custom ? `Done! The bid is now ${v}.` : `Done! The bid is ${v} again.`;
  if (row.field === 'budget') return custom ? `Done! The budget is now ${v}.` : `Done! The budget is ${v} again.`;
  return `Done! It is ${String(row.old_value).toUpperCase() === 'PAUSED' ? 'paused' : 'on'} again.`;
}

/**
 * Refuses an undo when the last sync saw this thing with a different value than our change
 * left it at — meaning it was changed somewhere we did not record, such as Amazon's own
 * console. Only trusted when that sync is clearly newer than the change; before then the
 * synced copy may simply not have caught up.
 */
async function driftReason(dbName: string, row: ChangeEventRow): Promise<string | null> {
  if (row.field === 'created' || !row.entity_id || row.new_value == null) return null;
  const different = 'It has been changed outside Bid Bison since then, so we will not overwrite it.';
  const after = row.created_at + SYNC_SLACK_SECONDS;

  if (row.entity_type === 'keyword' || row.entity_type === 'target') {
    const snap = (await changeEventRepository.targets(dbName, row.marketplace_id, [row.entity_id]).catch(() => new Map())).get(row.entity_id);
    if (!snap || snap.synced_at == null || snap.synced_at < after) return null;
    if (row.field === 'bid' && snap.bid != null && Math.abs(snap.bid - Number(row.new_value)) >= 0.005) return different;
    if (row.field === 'state' && snap.state && snap.state !== row.new_value.toUpperCase()) return different;
    return null;
  }
  if (row.entity_type === 'campaign') {
    const snap = (await changeEventRepository.campaigns(dbName, row.marketplace_id, [row.entity_id]).catch(() => new Map())).get(row.entity_id);
    if (!snap || snap.synced_at == null || snap.synced_at < after) return null;
    if (row.field === 'budget' && snap.budget != null && Math.abs(snap.budget - Number(row.new_value)) >= 0.005) return different;
    if (row.field === 'state' && snap.state && snap.state !== row.new_value.toUpperCase()) return different;
  }
  return null;
}

const FULL_AD_TYPE: Record<string, string> = {
  SP: 'SPONSORED_PRODUCTS', SB: 'SPONSORED_BRANDS', SD: 'SPONSORED_DISPLAY',
};

/** Shapes a History row as the week-undo's candidate, so its proven routing can be reused. */
export function asCandidate(
  row: ChangeEventRow,
  kind: 'bid' | 'budget' | 'state',
  value: string,
): UndoCandidate {
  const entityType = kind === 'budget'
    ? (row.entity_type === 'portfolio' ? 'portfolio_budget' : 'campaign_budget')
    : kind === 'state'
      ? (row.entity_type === 'campaign' ? 'campaign_state' : row.entity_type === 'target' ? 'target_state' : 'keyword_state')
      : row.entity_type;
  return {
    entity_type: entityType,
    entity_id: String(row.entity_id),
    entity_text: row.entity_label,
    campaign_id: row.campaign_id,
    campaign_name: row.campaign_name,
    ad_group_id: row.ad_group_id,
    match_type: row.match_type,
    advertising_type: FULL_AD_TYPE[row.ad_type ?? 'SP'] ?? 'SPONSORED_PRODUCTS',
    current_bid: null,
    current_budget: null,
    original_bid: kind === 'bid' ? Number(value) : null,
    original_budget: kind === 'budget' ? Number(value) : null,
    original_state: kind === 'state' ? value.toUpperCase() : null,
  };
}

/** Sends one value to Amazon and throws unless Amazon confirms it. */
async function sendOne(
  dbName: string,
  marketplaceId: string,
  row: ChangeEventRow,
  kind: 'bid' | 'budget' | 'state',
  value: string,
): Promise<void> {
  const client = new AmazonAdvertisingClient(dbName, marketplaceId);
  const id = String(row.entity_id);
  let resp: unknown;

  try {
    if (row.entity_type === 'ad_group') {
      resp = await client.updateAdGroup({
        adGroupId: id, campaignId: row.campaign_id,
        ...(kind === 'bid' ? { defaultBid: Number(value) } : { state: value.toLowerCase() }),
      });
    } else if (row.entity_type === 'product_ad') {
      resp = row.ad_type === 'SD'
        ? await client.bulkUpdateSdProductAdStates([{ adId: id, state: value.toUpperCase() }])
        : await client.bulkUpdateProductAdStates([{ adId: id, state: value.toUpperCase() }]);
    } else {
      const c = asCandidate(row, kind, value);
      const key = routeKey(c, kind);
      if (!key) throw new UndoRefused('This kind of change cannot be undone here.');
      resp = await sendRestore(client, key, [c]);
    }
  } catch (err) {
    if (err instanceof UndoRefused) throw err;
    throw new Error(`Amazon did not accept the change: ${(err as Error).message}`);
  }

  if (!acceptedIds(resp).has(id)) {
    const first = Array.isArray(resp) ? (resp[0] as { code?: string; details?: string } | undefined) : undefined;
    throw new Error(`Amazon did not accept the change${first?.details ? `: ${first.details}` : first?.code ? ` (${first.code})` : ''}.`);
  }
}

/** Removes a negative the seller (or Bid Bison) added, through the Manage negatives path. */
async function removeNegative(dbName: string, userId: string, marketplaceId: string, row: ChangeEventRow): Promise<void> {
  const type = row.entity_type as 'negative_keyword' | 'negative_target';
  const rowId = await changeEventRepository.negativeRowId(dbName, marketplaceId, type, String(row.entity_id));
  if (!rowId) {
    throw new UndoRefused('We could not find it any more. It may have been removed already.');
  }
  // Imported lazily: advertising.service imports this module's sibling, and a static import
  // here would make the two load each other.
  const { advertisingService } = await import('./advertising.service.js');
  await advertisingService.deleteNegativeTargeting(
    userId, { marketplace_id: marketplaceId, ids: [rowId] }, { recordHistory: false },
  );
  // The delete reports per item rather than throwing; the row being gone is the real answer.
  const still = await changeEventRepository.negativeRowId(dbName, marketplaceId, type, String(row.entity_id));
  if (still) throw new Error('Amazon did not remove it. Please try again in a minute.');
}

/**
 * Keeps the synced copy in step, so the rest of the app shows the restored value before the
 * next sync. Best-effort: the change is already live on Amazon.
 */
async function updateLocalCopy(
  dbName: string, marketplaceId: string, row: ChangeEventRow, field: string, value: string,
): Promise<void> {
  const pool = getTenantPool(dbName);
  const id = String(row.entity_id);
  try {
    if (row.entity_type === 'keyword' || row.entity_type === 'target') {
      const col = field === 'bid' ? 'keyword_bid' : 'ad_keyword_status';
      await pool.query(
        `UPDATE all_targeting_list SET ${col} = ?, updated_at = UNIX_TIMESTAMP() WHERE keyword_id = ? AND marketplace_id = ?`,
        [field === 'bid' ? Number(value) : value, id, marketplaceId],
      );
    } else if (row.entity_type === 'campaign' && field === 'state') {
      await advertisingRepository.bulkUpdateCampaignStates(dbName, [{ campaign_id: id, state: value }]);
    } else if (row.entity_type === 'campaign' && field === 'budget') {
      await pool.query(
        'UPDATE all_campaign_list SET budget_amount = ? WHERE campaign_id = ? AND marketplace_id = ?',
        [Number(value), id, marketplaceId],
      );
    }
  } catch (err) {
    logger.warn(`history: local copy not updated for ${row.entity_type} ${id} — ${(err as Error).message}`);
  }
}
