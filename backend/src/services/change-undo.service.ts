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
import { maxBidResolver } from '../repositories/max-bid.repository.js';
import { logger } from '../utils/logger.js';
import { getPresetByName } from '../config/rule-presets.js';
import { noEmDash } from '../utils/plain-text.util.js';
import { entityLabelFor } from '../utils/target-label.util.js';
import { changeEffectService, type ChangeEffect } from './change-effect.service.js';
import type { HistoryKind } from '../utils/history-kind.util.js';
import { PLACEMENT_PREDICATE } from '../utils/outside-change.util.js';

const PLACEMENT_WORDS: Record<string, string> = {
  placement_top: 'Top of Search', placement_rest: 'Rest of Search', placement_product: 'Product pages',
};

export const HISTORY_PAGE_SIZE = 50;

/**
 * A sync newer than the change by at least this much, showing a different value, means the
 * value was changed somewhere else. The slack covers a sync that was already running when
 * the change was made and wrote the value it had read a moment earlier.
 */
const SYNC_SLACK_SECONDS = 15 * 60;

/**
 * Bid Bison's own names without em dashes: a strategy row's name and values (they are
 * preset names) and the rule that made a change. A seller's campaign and keyword names are
 * left as they are.
 */
export function plainNames<T extends ChangeEventRow>(r: T): T {
  const strategy = r.entity_type === 'strategy';
  return {
    ...r,
    source_name: noEmDash(r.source_name),
    // Product targets in plain words ("Product B0..", "Views remarketing, 90 days").
    entity_label: strategy ? noEmDash(r.entity_label) : entityLabelFor(r.entity_type, r.entity_label),
    old_value: strategy ? noEmDash(r.old_value) : r.old_value,
    new_value: strategy ? noEmDash(r.new_value) : r.new_value,
  };
}

export interface HistoryItem extends ChangeEventRow {
  can_undo: boolean;
  cant_undo_reason: string | null;
  /** How many OLDER changes of the same thing and kind exist ("View older changes (N)"). */
  older_count: number;
  /** What the change did, when there are numbers to say it with. */
  effect: ChangeEffect | null;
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
  campaign:         ['budget', 'state', 'name', 'placement_top', 'placement_rest', 'placement_product'],
  ad_group:         ['bid', 'state'],
  portfolio:        ['budget'],
  product_ad:       ['state'],
  negative_keyword: ['created'],
  strategy:         ['strategy'],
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
  if (row.field === 'campaign_removed') {
    return row.entity_type === 'rule'
      ? 'Putting the campaign back would give it two things setting its bids again. Add it to the rule on the Rule Book page if you want the rule to set its bids instead.'
      : 'Putting the campaign back would give it two strategies again. Add it on the AI Strategies page if you want it there instead.';
  }
  if (row.entity_type === 'strategy' && !getPresetByName(row.old_value)) {
    return "We can't tell which strategy it was before, so switch it on the AI Strategies page.";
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
    q: { marketplaceId: string; who: HistoryWho; since: number | null; until?: number | null; ruleId?: number | null; search: string; page: number; order?: 'newest' | 'oldest'; kind?: HistoryKind | null },
  ): Promise<HistoryPage> {
    const page = Math.max(1, Math.floor(q.page) || 1);
    // Autopilot works through ordinary rules, so its changes are stored as source "rule";
    // they are told apart by whether Autopilot owns the rule.
    const owned = await autopilotRepository.listOwnMasterIds(dbName, q.marketplaceId).catch(() => new Set<number>());
    const { rows, hasMore } = await changeEventRepository.listGroups(dbName, {
      autopilotRuleIds: [...owned],
      marketplaceId: q.marketplaceId, who: q.who, since: q.since, until: q.until ?? null, ruleId: q.ruleId ?? null,
      search: q.search.trim().slice(0, 100), order: q.order === 'oldest' ? 'oldest' : 'newest',
      kind: q.kind ?? null, page, pageSize: HISTORY_PAGE_SIZE,
    });

    const [latest, rules, campaigns, counts, effects] = await Promise.all([
      changeEventRepository.latestIds(dbName, q.marketplaceId, rows),
      changeEventRepository.ruleNames(
        dbName, rows.filter((r) => r.source !== 'you' && !r.source_name && r.source_id).map((r) => Number(r.source_id)),
      ),
      changeEventRepository.campaignNames(
        dbName, q.marketplaceId,
        rows.filter((r) => !r.campaign_name && r.campaign_id).map((r) => String(r.campaign_id)),
      ),
      changeEventRepository.groupCounts(dbName, q.marketplaceId, rows),
      // A card is its thing's newest change, so its numbers run up to yesterday.
      changeEffectService.effectsFor(dbName, q.marketplaceId, rows),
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
        older_count: r.entity_id
          ? Math.max(0, (counts.get(timelineKey(r.entity_type, r.entity_id, r.field)) ?? 1) - 1)
          : 0,
        effect: effects.get(r.id) ?? null,
      };
    }).map(plainNames);

    return { items, has_more: hasMore, page, currency: currencySymbolFor(q.marketplaceId) };
  },

  /**
   * Every change in a period, one row per change (not one card per thing), for B Mate: "all
   * the budget changes this month". Names filled in as in `list`; no effect line and no undo
   * check (those are per card, see `list`).
   */
  async listEvents(
    dbName: string,
    q: { marketplaceId: string; who: HistoryWho; since: number | null; until: number | null; kind: HistoryKind | null; page: number; pageSize: number },
  ): Promise<{ items: ChangeEventRow[]; has_more: boolean; currency: string }> {
    const owned = await autopilotRepository.listOwnMasterIds(dbName, q.marketplaceId).catch(() => new Set<number>());
    const { rows, hasMore } = await changeEventRepository.list(dbName, {
      autopilotRuleIds: [...owned],
      marketplaceId: q.marketplaceId, who: q.who, since: q.since, until: q.until, search: '',
      kind: q.kind, page: Math.max(1, q.page), pageSize: q.pageSize, order: 'newest',
    });
    const [rules, campaigns] = await Promise.all([
      changeEventRepository.ruleNames(dbName, rows.filter((r) => r.source !== 'you' && !r.source_name && r.source_id).map((r) => Number(r.source_id))),
      changeEventRepository.campaignNames(dbName, q.marketplaceId, rows.filter((r) => !r.campaign_name && r.campaign_id).map((r) => String(r.campaign_id))),
    ]);
    const items = rows.map((r): ChangeEventRow => ({
      ...r,
      source: (r.source === 'rule' || r.source === 'harvest') && r.source_id != null && owned.has(r.source_id) ? 'autopilot' : r.source,
      campaign_name: r.campaign_name ?? (r.campaign_id ? campaigns.get(r.campaign_id) ?? null : null),
      entity_label: r.entity_label ?? (r.entity_type === 'campaign' && r.campaign_id ? campaigns.get(r.campaign_id) ?? null : null),
      source_name: r.source_name ?? (r.source_id ? rules.get(r.source_id) ?? null : null),
    })).map(plainNames);
    return { items, has_more: hasMore, currency: currencySymbolFor(q.marketplaceId) };
  },

  /**
   * "View older changes": every change of one thing and kind, newest first, each with what it
   * did. Each change's numbers run only up to the next change, so a later change's effect is
   * never credited to an earlier one. Only the newest can be undone.
   */
  async group(
    dbName: string,
    q: { marketplaceId: string; entityType: string; entityId: string; field: string },
  ): Promise<{ items: HistoryItem[]; currency: string }> {
    const rows = await changeEventRepository.groupRows(dbName, q.marketplaceId, q.entityType, q.entityId, q.field);
    const owned = await autopilotRepository.listOwnMasterIds(dbName, q.marketplaceId).catch(() => new Set<number>());
    const next = new Map<number, number | null>();
    rows.forEach((r, i) => next.set(r.id, i === 0 ? null : rows[i - 1]!.created_at));
    const [rules, effects] = await Promise.all([
      changeEventRepository.ruleNames(
        dbName, rows.filter((r) => r.source !== 'you' && !r.source_name && r.source_id).map((r) => Number(r.source_id)),
      ),
      changeEffectService.effectsFor(dbName, q.marketplaceId, rows, next),
    ]);
    const newestId = rows[0]?.id;
    const items = rows.map((r): HistoryItem => {
      const reason = cantUndoReason(r, newestId);
      const byAutopilot = (r.source === 'rule' || r.source === 'harvest') && r.source_id != null && owned.has(r.source_id);
      return {
        ...r,
        source: byAutopilot ? 'autopilot' : r.source,
        source_name: r.source_name ?? (r.source_id ? rules.get(r.source_id) ?? null : null),
        can_undo: reason == null,
        cant_undo_reason: reason,
        older_count: 0,
        effect: effects.get(r.id) ?? null,
      };
    }).map(plainNames);
    return { items, currency: currencySymbolFor(q.marketplaceId) };
  },

  // ─── undo ──────────────────────────────────────────────────────────────────

  async undo(
    dbName: string,
    userId: string,
    marketplaceId: string,
    id: number,
  ): Promise<{ undo_id: number | null; message: string }> {
    const row = await changeEventRepository.getById(dbName, id);
    if (!row || row.marketplace_id !== marketplaceId) throw new UndoRefused('That change was not found.');

    const latest = await changeEventRepository.latestIds(dbName, marketplaceId, [row]);
    const reason = cantUndoReason(row, latest.get(timelineKey(row.entity_type, row.entity_id ?? '', row.field)));
    if (reason) throw new UndoRefused(reason);

    const drift = await driftReason(dbName, row);
    if (drift) throw new UndoRefused(drift);

    // An undo never puts a bid back above the seller's max bid (account_max_bids).
    if (row.field === 'bid' && (row.entity_type === 'keyword' || row.entity_type === 'target')) {
      const max = (await maxBidResolver(dbName, marketplaceId))(row.ad_type, row.campaign_id);
      if (max != null && Number(row.old_value) > max + 1e-9) {
        const cur = currencySymbolFor(marketplaceId);
        throw new UndoRefused(`That would set the bid back to ${cur}${Number(row.old_value).toFixed(2)}, above your max bid of ${cur}${max.toFixed(2)}.`);
      }
    }

    const entityId = String(row.entity_id);
    let undoEvent: Omit<ChangeEventInput, 'marketplace_id' | 'source' | 'undo_of_id'>;

    if (row.entity_type === 'strategy') {
      // Back to the strategy it had before this change, on the same campaigns and settings.
      const preset = getPresetByName(row.old_value);
      if (!preset) throw new UndoRefused("We can't tell which strategy it was before.");
      const { rulePresetService } = await import('./rule-preset.service.js');
      try {
        await rulePresetService.changeStrategy(userId, Number(entityId), { marketplace_id: marketplaceId, preset_key: preset.key }, { recordHistory: false });
      } catch (err) {
        throw new UndoRefused((err as Error).message);
      }
      undoEvent = { ...context(row), field: 'strategy', old_value: row.new_value, new_value: preset.name };
    } else if (row.entity_type === 'campaign' && row.field === 'name') {
      if (!row.old_value) throw new UndoRefused("We don't know the name it had before.");
      await renameCampaign(dbName, marketplaceId, row, row.old_value);
      await updateLocalCopy(dbName, marketplaceId, row, 'name', row.old_value);
      undoEvent = { ...context(row), entity_label: row.old_value, campaign_name: row.old_value, field: 'name', old_value: row.new_value, new_value: row.old_value };
    } else if (row.entity_type === 'campaign' && PLACEMENT_PREDICATE[row.field]) {
      await restorePlacement(userId, marketplaceId, row);
      undoEvent = { ...context(row), field: row.field as ChangeEventInput['field'], old_value: row.new_value, new_value: row.old_value };
    } else if (row.field === 'created' && (row.entity_type === 'negative_keyword' || row.entity_type === 'negative_target')) {
      await removeNegative(dbName, userId, marketplaceId, row);
      undoEvent = { ...context(row), field: 'removed' };
    } else {
      // Adding a keyword is undone by PAUSING it: Amazon's remove is permanent, a pause is not,
      // and a paused keyword spends nothing.
      const field = row.field === 'created' ? 'state' : row.field;
      // One step back, always: the value just before this change.
      const target = row.field === 'created' ? 'PAUSED' : String(row.old_value);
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
    return { undo_id: undoId, message: doneMessage(row, currencySymbolFor(marketplaceId)) };
  },
};

/** Puts a campaign's old name back on Amazon, through the update route of its ad type. */
async function renameCampaign(dbName: string, marketplaceId: string, row: ChangeEventRow, name: string): Promise<void> {
  const client = new AmazonAdvertisingClient(dbName, marketplaceId);
  const id = String(row.entity_id);
  const ad = String(row.ad_type ?? 'SP').toUpperCase();
  const res = ad === 'SB' ? await client.bulkUpdateSBCampaigns([{ campaignId: id, name } as never])
    : ad === 'SD' ? await client.bulkUpdateSDCampaigns([{ campaignId: id, name }])
      : await client.updateCampaign({ campaignId: id, name });
  const r = (Array.isArray(res) ? res : []) as Array<{ code?: string; details?: string }>;
  if (!r.some((x) => x?.code === 'SUCCESS')) throw new UndoRefused(`Amazon did not accept it: ${r[0]?.details ?? r[0]?.code ?? 'no answer'}`);
}

/**
 * Puts a Sponsored Products placement adjustment back through the app's own placement path
 * (account placement limit, Amazon's per-campaign answer, stored copy updated). History is
 * written by the undo itself, so the path records none.
 */
async function restorePlacement(userId: string, marketplaceId: string, row: ChangeEventRow): Promise<void> {
  const { advertisingService } = await import('./advertising.service.js');
  const res = await advertisingService.bulkUpdateCampaignPlacements(
    userId,
    { marketplace_id: marketplaceId, updates: [{ campaign_id: String(row.entity_id), placement: PLACEMENT_PREDICATE[row.field]!, percentage: Number(row.old_value) }] },
    { source: 'you', recordHistory: false },
  ).catch((err: unknown) => { throw new UndoRefused(`Amazon did not accept it: ${err instanceof Error ? err.message : String(err)}`); });
  const action = ((res as unknown as { actions?: Array<{ status: string; error?: string | null }> }).actions ?? [])[0];
  if (action?.status !== 'applied') throw new UndoRefused(`Amazon did not accept it: ${action?.error ?? 'no answer'}`);
}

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
export function doneMessage(row: ChangeEventRow, currency: string): string {
  const money = (v: string | null): string => (v == null ? '' : `${currency}${Number(v).toFixed(2)}`);
  if (row.field === 'created') {
    return row.entity_type.startsWith('negative')
      ? 'Done! It has been removed.'
      : 'Done! It has been paused, so it will not spend anything.';
  }
  if (row.field === 'strategy') return `Done! It is back on "${noEmDash(row.old_value)}". Bids follow it from the next run.`;
  if (row.field === 'bid') return `Done! The bid is ${money(row.old_value)} again.`;
  if (row.field === 'budget') return `Done! The budget is ${money(row.old_value)} again.`;
  if (row.field === 'name') return `Done! It is called "${noEmDash(row.old_value)}" again.`;
  if (PLACEMENT_PREDICATE[row.field]) return `Done! The ${PLACEMENT_WORDS[row.field]} adjustment is ${Number(row.old_value)}% again.`;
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
    if (row.field === 'name' && snap.name && snap.name !== row.new_value) return different;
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
    } else if (row.entity_type === 'campaign' && field === 'name') {
      await pool.query(
        'UPDATE all_campaign_list SET campaign_name = ? WHERE campaign_id = ? AND marketplace_id = ?',
        [value, id, marketplaceId],
      );
    } else if (row.entity_type === 'campaign' && field === 'budget') {
      await pool.query(
        'UPDATE all_campaign_list SET budget_amount = ? WHERE campaign_id = ? AND marketplace_id = ?',
        [Number(value), id, marketplaceId],
      );
    }
  } catch (err) {
    logger.warn(`history: local copy not updated for ${row.entity_type} ${id} - ${(err as Error).message}`);
  }
}
