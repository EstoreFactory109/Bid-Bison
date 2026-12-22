/**
 * Tests for the no-card data-fetch gate.
 *
 * THE RULE THESE PIN. A seller who connects Amazon but never adds a card gets 30
 * days of normal background fetching from signup, then every Amazon-touching job
 * stops. Adding a card restarts it and back-fills the missed days — capped at 60,
 * the history every Amazon report type can still serve. Admins, agencies and
 * agency-managed clients are never gated: they have no card of their own to add.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: {
    findFetchGateRow:     vi.fn(),
    markDataFetchPaused:  vi.fn(),
    clearDataFetchPaused: vi.fn(),
    findActiveWithDb:     vi.fn(),
  },
}));

vi.mock('../../repositories/event-seeder.repository.js', () => ({
  eventSeederRepository: {
    reactivateBackfillForUser: vi.fn(),
    getActiveConfigs:          vi.fn(),
    getActiveCampaignAdTypes:  vi.fn(),
    getExistingEventDates:     vi.fn(),
    bulkInsertEvents:          vi.fn(),
    syncPendingReportsCount:   vi.fn(),
    deactivatePreviousStatus:  vi.fn(),
  },
}));

vi.mock('../../lib/queue.js', () => ({
  campaignSyncQueue: { add: vi.fn().mockResolvedValue({ id: 'job-mock' }) },
}));

import {
  dataFetchGate,
  isFetchAllowedRow,
  isReportFetchAllowedRow,
  NO_CARD_FETCH_DAYS,
  RESUME_BACKFILL_DAYS,
  type FetchGateRow,
} from '../../services/data-fetch-gate.service.js';
import { eventSeederService } from '../../services/event-seeder.service.js';
import { userRepository } from '../../repositories/user.repository.js';
import { eventSeederRepository } from '../../repositories/event-seeder.repository.js';

const DAY = 86_400;
const NOW = 1_800_000_000;

const seller = (over: Partial<FetchGateRow> = {}): FetchGateRow => ({
  user_type: 3,
  parent: 0,
  stripe_status: null,
  created_at: NOW - 40 * DAY,
  agency_managed: 0,
  ...over,
});

const gateRow = (over: Record<string, unknown> = {}) => ({
  id: 7,
  db_name: 'esf_db_abc_seller',
  data_fetch_paused_at: null as number | null,
  ...seller({ created_at: Math.floor(Date.now() / 1000) - 40 * DAY }),
  ...over,
});

beforeEach(() => {
  const u = vi.mocked(userRepository);
  u.findFetchGateRow.mockResolvedValue(undefined);
  u.markDataFetchPaused.mockResolvedValue(true);
  u.clearDataFetchPaused.mockResolvedValue(true);
  u.findActiveWithDb.mockResolvedValue([]);

  const r = vi.mocked(eventSeederRepository);
  r.reactivateBackfillForUser.mockResolvedValue(undefined);
  r.getActiveConfigs.mockResolvedValue([]);
  r.getActiveCampaignAdTypes.mockResolvedValue(new Set<string>());
  r.getExistingEventDates.mockResolvedValue(new Set<string>());
  r.bulkInsertEvents.mockResolvedValue(0);
  r.syncPendingReportsCount.mockResolvedValue(undefined);
  r.deactivatePreviousStatus.mockResolvedValue(undefined);
});

describe('isFetchAllowedRow, a data-only account (central fetch)', () => {
  it('is always fetched, with no card and long past 30 days', () => {
    expect(isFetchAllowedRow(seller({ created_at: NOW - 400 * DAY, data_only: 1 }), NOW)).toBe(true);
    expect(isFetchAllowedRow(seller({ created_at: NOW - 400 * DAY, data_only: 0 }), NOW)).toBe(false);
  });
});

describe('isFetchAllowedRow, an account eStore Factory bills (central fetch)', () => {
  it('is fetched after its Bid Bison plan ended, until it is deleted', () => {
    expect(isFetchAllowedRow(seller({ created_at: NOW - 400 * DAY, stripe_status: 'canceled', billing_owner: 'esf' }), NOW)).toBe(true);
    expect(isFetchAllowedRow(seller({ created_at: NOW - 400 * DAY, stripe_status: 'canceled', billing_owner: 'esf', deleted_at: NOW - DAY }), NOW)).toBe(false);
  });

  it('a moved account still billed by Bid Bison keeps the usual rule', () => {
    expect(isFetchAllowedRow(seller({ created_at: NOW - 400 * DAY, stripe_status: 'canceled', billing_owner: 'bidbison' }), NOW)).toBe(false);
    expect(isFetchAllowedRow(seller({ created_at: NOW - 400 * DAY, stripe_status: 'canceled', billing_owner: null }), NOW)).toBe(false);
  });
});

describe('isFetchAllowedRow, a seller with no card', () => {
  it('fetches normally inside the first 30 days', () => {
    expect(isFetchAllowedRow(seller({ created_at: NOW - 29 * DAY }), NOW)).toBe(true);
  });

  it('stops once 30 days have passed since signup', () => {
    expect(isFetchAllowedRow(seller({ created_at: NOW - NO_CARD_FETCH_DAYS * DAY }), NOW)).toBe(false);
    expect(isFetchAllowedRow(seller({ created_at: NOW - 400 * DAY }), NOW)).toBe(false);
  });

  it('treats a missing signup date as long past the window', () => {
    expect(isFetchAllowedRow(seller({ created_at: null }), NOW)).toBe(false);
    expect(isFetchAllowedRow(seller({ created_at: 0 }), NOW)).toBe(false);
  });

  it.each(['paused', 'past_due', 'canceled', 'incomplete', 'inactive', ''])(
    'stays stopped with stripe_status=%j, none of these is a live card',
    (status) => {
      expect(isFetchAllowedRow(seller({ stripe_status: status }), NOW)).toBe(false);
    },
  );

  it('applies to organizations exactly as to sellers', () => {
    expect(isFetchAllowedRow(seller({ user_type: 4 }), NOW)).toBe(false);
  });

  it.each(['canceled', 'inactive', 'INACTIVE'])(
    'stops a cancelled subscription (%j) at once, even inside the first 30 days',
    (status) => {
      expect(isFetchAllowedRow(seller({ stripe_status: status, created_at: NOW - 3 * DAY }), NOW)).toBe(false);
    },
  );

  it('keeps a scheduled cancellation running until the paid period ends', () => {
    expect(isFetchAllowedRow(seller({ stripe_status: 'canceling', created_at: NOW - 3 * DAY }), NOW)).toBe(true);
  });

  it('still gives a brand-new account with no subscription yet its 30 days', () => {
    expect(isFetchAllowedRow(seller({ stripe_status: null, created_at: NOW - 3 * DAY }), NOW)).toBe(true);
  });
});

describe('isFetchAllowedRow, the 90-day no-card trial (collect-card toggle OFF)', () => {
  it('keeps fetching past day 30 while the trial is still running', () => {
    expect(isFetchAllowedRow(seller({ stripe_status: 'trialing', created_at: NOW - 60 * DAY }), NOW)).toBe(true);
  });

  it('stops once the trial ends and Stripe pauses the subscription', () => {
    expect(isFetchAllowedRow(seller({ stripe_status: 'paused', created_at: NOW - 91 * DAY }), NOW)).toBe(false);
  });
});

describe('isFetchAllowedRow, who keeps fetching regardless of age', () => {
  it.each(['trialing', 'active', 'canceling', 'ACTIVE'])('a seller with stripe_status=%j', (status) => {
    expect(isFetchAllowedRow(seller({ stripe_status: status }), NOW)).toBe(true);
  });

  it('admins and agencies', () => {
    expect(isFetchAllowedRow(seller({ user_type: 1 }), NOW)).toBe(true);
    expect(isFetchAllowedRow(seller({ user_type: 2 }), NOW)).toBe(true);
  });

  it('a client created by an agency (users.parent)', () => {
    expect(isFetchAllowedRow(seller({ parent: 12 }), NOW)).toBe(true);
  });

  it('a client linked to an agency through agency_seller_mapping', () => {
    expect(isFetchAllowedRow(seller({ agency_managed: 1 }), NOW)).toBe(true);
    expect(isFetchAllowedRow(seller({ agency_managed: true }), NOW)).toBe(true);
  });

  it('the ESF Pro plan, even when stripe_status reads canceled (That Mouse, Dec 2026)', () => {
    const old = NOW - 90 * 86_400;
    expect(isFetchAllowedRow(seller({ stripe_status: 'canceled', created_at: old }), NOW)).toBe(false);
    expect(isFetchAllowedRow(seller({ stripe_status: 'canceled', created_at: old, managed_plan_at: 1_790_000_000 }), NOW)).toBe(true);
    // a deleted account is never fetched
    expect(isFetchAllowedRow(seller({ stripe_status: 'canceled', created_at: old, managed_plan_at: 1_790_000_000, deleted_at: NOW }), NOW)).toBe(false);
  });
});

describe('dataFetchGate.isAllowed', () => {
  it('rules on the stored row', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(gateRow());
    expect(await dataFetchGate.isAllowed(7)).toBe(false);
  });

  it('fails OPEN on a DB error, a blip must not stop a paying customer', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockRejectedValue(new Error('ECONNRESET'));
    expect(await dataFetchGate.isAllowed(7)).toBe(true);
  });

  it('fails open for an unknown user id', async () => {
    expect(await dataFetchGate.isAllowed(999)).toBe(true);
  });
});

describe('reconcileFetchState, the cut-off (viewing is free: only a deleted account stops)', () => {
  it('latches data_fetch_paused_at the first time an account is deleted', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(gateRow({ deleted_at: 1 }));

    expect(await eventSeederService.reconcileFetchState('7')).toBe(false);
    expect(userRepository.markDataFetchPaused).toHaveBeenCalledWith('7');
    expect(eventSeederRepository.reactivateBackfillForUser).not.toHaveBeenCalled();
  });

  it('does not re-latch an account that is already paused', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(gateRow({ data_fetch_paused_at: 1, deleted_at: 1 }));

    expect(await eventSeederService.reconcileFetchState('7')).toBe(false);
    expect(userRepository.markDataFetchPaused).not.toHaveBeenCalled();
  });

  it('keeps fetching for a seller with no card long past 30 days', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(gateRow());

    expect(await eventSeederService.reconcileFetchState('7')).toBe(true);
    expect(userRepository.markDataFetchPaused).not.toHaveBeenCalled();
  });

  it('re-opens an account paused under the old card rule, with the 60-day back-fill', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(gateRow({ data_fetch_paused_at: 1 }));

    expect(await eventSeederService.reconcileFetchState('7')).toBe(true);
    expect(userRepository.clearDataFetchPaused).toHaveBeenCalledWith('7');
  });

  it('leaves a seller inside the window alone', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(
      gateRow({ created_at: Math.floor(Date.now() / 1000) - 5 * DAY }),
    );

    expect(await eventSeederService.reconcileFetchState('7')).toBe(true);
    expect(userRepository.markDataFetchPaused).not.toHaveBeenCalled();
    expect(userRepository.clearDataFetchPaused).not.toHaveBeenCalled();
  });
});

describe('reconcileFetchState, resuming after a card is added', () => {
  const resumed = () => gateRow({
    stripe_status: 'active',
    data_fetch_paused_at: Math.floor(Date.now() / 1000) - 120 * DAY,
  });

  it('releases the latch and re-opens the backfill at 60 days, however long the gap', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(resumed());

    expect(await eventSeederService.reconcileFetchState('7')).toBe(true);
    expect(userRepository.clearDataFetchPaused).toHaveBeenCalledWith('7');
    expect(RESUME_BACKFILL_DAYS).toBe(60);
    expect(eventSeederRepository.reactivateBackfillForUser)
      .toHaveBeenCalledWith('esf_db_abc_seller', RESUME_BACKFILL_DAYS);
  });

  it('seeds straight away instead of waiting for the 01:00 run', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(resumed());

    await eventSeederService.reconcileFetchState('7');
    expect(eventSeederRepository.getActiveConfigs).toHaveBeenCalledWith('esf_db_abc_seller');
  });

  it('runs the backfill only for the caller that cleared the latch', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(resumed());
    vi.mocked(userRepository.clearDataFetchPaused).mockResolvedValue(false);

    expect(await eventSeederService.reconcileFetchState('7')).toBe(true);
    expect(eventSeederRepository.reactivateBackfillForUser).not.toHaveBeenCalled();
  });

  it('re-latches when the backfill cannot be opened, so the next run retries it', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(resumed());
    vi.mocked(eventSeederRepository.reactivateBackfillForUser).mockRejectedValue(new Error('tenant down'));

    await expect(eventSeederService.reconcileFetchState('7')).rejects.toThrow('tenant down');
    expect(userRepository.markDataFetchPaused).toHaveBeenCalledWith('7');
  });

  it('does nothing for a live account that was never paused', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(gateRow({ stripe_status: 'active' }));

    expect(await eventSeederService.reconcileFetchState('7')).toBe(true);
    expect(userRepository.clearDataFetchPaused).not.toHaveBeenCalled();
    expect(eventSeederRepository.reactivateBackfillForUser).not.toHaveBeenCalled();
  });
});

describe('seeding a deleted account', () => {
  it('seedForUser seeds nothing, a credential reconnect cannot restart fetching', async () => {
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(gateRow({ data_fetch_paused_at: 1, deleted_at: 1 }));

    expect(await eventSeederService.seedForUser('7', 'esf_db_abc_seller')).toBe(0);
    expect(eventSeederRepository.getActiveConfigs).not.toHaveBeenCalled();
  });

  it('seedAll skips the deleted account and still seeds the others', async () => {
    vi.mocked(userRepository.findActiveWithDb).mockResolvedValue([
      { id: 7, db_name: 'esf_db_abc_seller', email: 'a@x.com', name: 'A' },
      { id: 8, db_name: 'esf_db_def_live',   email: 'b@x.com', name: 'B' },
    ]);
    vi.mocked(userRepository.findFetchGateRow).mockImplementation(async (id) =>
      String(id) === '7' ? gateRow({ deleted_at: 1 }) : gateRow({ id: 8, db_name: 'esf_db_def_live', stripe_status: 'active' }),
    );

    await eventSeederService.seedAll();

    const seeded = vi.mocked(eventSeederRepository.getActiveConfigs).mock.calls.map((c) => c[0]);
    expect(seeded).toEqual(['esf_db_def_live']);
    expect(userRepository.markDataFetchPaused).toHaveBeenCalledWith('7');
  });
});

describe('isReportFetchAllowedRow, an account eStore Factory serves (central fetch, existing-accounts cleanup)', () => {
  const cancelled = { created_at: NOW - 400 * DAY, stripe_status: 'canceled', sf_user_id: '6b2185a7b8114d3d5a75507c' };
  it('reports are fetched for a served account whose Bid Bison plan was cancelled', () => {
    expect(isReportFetchAllowedRow(seller({ ...cancelled, esf_served_at: NOW - DAY }), NOW)).toBe(true);
  });
  it('every account that is not deleted is fetched, card or not (viewing is free, Dec 2026)', () => {
    expect(isReportFetchAllowedRow(seller(cancelled), NOW)).toBe(true);
    expect(isReportFetchAllowedRow(seller({ ...cancelled, esf_served_at: null, stripe_status: null }), NOW)).toBe(true);
    expect(isReportFetchAllowedRow(seller({ ...cancelled, deleted_at: NOW - DAY }), NOW)).toBe(false);
  });
  it('workers that act on Amazon stay off for a served account (rules, Autopilot, day-parting use isFetchAllowedRow)', () => {
    expect(isFetchAllowedRow(seller({ ...cancelled, esf_served_at: NOW - DAY }), NOW)).toBe(false);
  });
  it('a deleted or closed served account is not fetched', () => {
    expect(isReportFetchAllowedRow(seller({ ...cancelled, esf_served_at: NOW - DAY, deleted_at: NOW - DAY }), NOW)).toBe(false);
  });
  it('a paying linked account is fetched as before, served or not', () => {
    expect(isReportFetchAllowedRow(seller({ ...cancelled, stripe_status: 'active' }), NOW)).toBe(true);
    expect(isReportFetchAllowedRow(seller({ ...cancelled, stripe_status: 'trialing' }), NOW)).toBe(true);
  });
});

describe('seedAll: a served account with a cancelled Bid Bison plan is still seeded (reports only)', () => {
  it('is seeded and never marked paused', async () => {
    vi.mocked(userRepository.findActiveWithDb).mockResolvedValue([
      { id: 192, db_name: 'esf_db_abc_linked', email: 'l@x.com', name: 'L' },
    ]);
    vi.mocked(userRepository.findFetchGateRow).mockResolvedValue(
      gateRow({ id: 192, db_name: 'esf_db_abc_linked', stripe_status: 'canceled', sf_user_id: '6b2185a7b8114d3d5a75507c', esf_served_at: NOW }),
    );
    await eventSeederService.seedAll();
    const seeded = vi.mocked(eventSeederRepository.getActiveConfigs).mock.calls.map((c) => c[0]);
    expect(seeded).toContain('esf_db_abc_linked');
    expect(userRepository.markDataFetchPaused).not.toHaveBeenCalledWith('192');
  });
});
