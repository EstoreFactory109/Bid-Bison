/**
 * Activity monitoring: which pings are recorded, who is credited with them, and how visits
 * become sittings for the admin User Activity page.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/user-activity.repository.js', () => ({
  userActivityRepository: {
    upsertVisit: vi.fn(),
    touchStatus: vi.fn(),
    userType: vi.fn(),
    isAgencyOf: vi.fn(),
    listActiveSince: vi.fn(),
    liveOwnerVisits: vi.fn(),
    listVisits: vi.fn(),
    findUser: vi.fn(),
    namesOf: vi.fn(),
    deleteOlderThan: vi.fn(),
  },
}));

import { userActivityRepository as repo } from '../../repositories/user-activity.repository.js';
import {
  recordPing, buildSittings, ownerSecondsSince, overview, purgeExpired,
} from '../../services/user-activity.service.js';
import { isTrackedPath, normaliseActivityPath, pageLabel } from '../../utils/activity-pages.util.js';

const VISIT = 'visit-aaaaaaaa';
const SITTING = 'sitting-bbbbbbbb';
const m = repo as unknown as Record<string, ReturnType<typeof vi.fn>>;

// Each test uses its own user id: the user-type and agency lookups are cached per process.
let nextUser = 1000;
const ping = (over: Record<string, unknown> = {}) => ({
  userId: String(nextUser), type: 'view', visitId: VISIT, activityId: SITTING, path: '/dashboard', now: 1_000_000, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  nextUser += 1;
  m['userType']!.mockResolvedValue(3);
  m['isAgencyOf']!.mockResolvedValue(true);
});

describe('activity pages', () => {
  it('names known pages and falls back to the last segment', () => {
    expect(pageLabel('/keyword-report')).toBe('Keyword Report');
    expect(pageLabel('/keyword-management/keyword-harvesting/manage-negatives')).toBe('Manage Negatives');
    expect(pageLabel('/campaign/123')).toBe('Campaigns');
    expect(pageLabel('/brand-new-page')).toBe('Brand new page');
  });

  it('records customer pages only', () => {
    expect(isTrackedPath(normaliseActivityPath('/dashboard?x=1'))).toBe(true);
    expect(isTrackedPath(normaliseActivityPath('/sign-in'))).toBe(false);
    expect(isTrackedPath(normaliseActivityPath('/manage-user'))).toBe(false);
    expect(isTrackedPath(normaliseActivityPath('/callbacksp'))).toBe(false);
    expect(isTrackedPath(normaliseActivityPath('/'))).toBe(false);
    expect(normaliseActivityPath('/x<script>')).toBeNull();
  });
});

describe('recordPing', () => {
  it('records the owner and moves their last seen (forced on a page open)', async () => {
    expect(await recordPing(ping())).toEqual({ recorded: true });
    expect(m['upsertVisit']).toHaveBeenCalledWith(expect.objectContaining({ actorKind: 'owner', actorId: null, label: 'Dashboard' }));
    expect(m['touchStatus']).toHaveBeenCalledWith(nextUser, '/dashboard', 1_000_000, { force: true, throttleSec: 60 });
  });

  it('a heartbeat moves last seen only through the throttle', async () => {
    await recordPing(ping({ type: 'beat' }));
    expect(m['touchStatus']).toHaveBeenCalledWith(nextUser, '/dashboard', 1_000_000, { force: false, throttleSec: 60 });
  });

  it('staff inside the account are recorded but never count as the customer', async () => {
    await recordPing(ping({ impersonatorId: '7', impersonatorRole: 'admin' }));
    expect(m['upsertVisit']).toHaveBeenCalledWith(expect.objectContaining({ actorKind: 'admin', actorId: 7 }));
    await recordPing(ping({ impersonatorId: '9', impersonatorRole: 'account_manager' }));
    expect(m['upsertVisit']).toHaveBeenLastCalledWith(expect.objectContaining({ actorKind: 'account_manager', actorId: 9 }));
    expect(m['touchStatus']).not.toHaveBeenCalled();
  });

  it('an agency inside its client is marked agency; an unmapped agency id is not named', async () => {
    await recordPing(ping({ via: 'agency', agencyId: 55 }));
    expect(m['upsertVisit']).toHaveBeenCalledWith(expect.objectContaining({ actorKind: 'agency', actorId: 55 }));
    m['isAgencyOf']!.mockResolvedValue(false);
    await recordPing(ping({ via: 'agency', agencyId: 56 }));
    expect(m['upsertVisit']).toHaveBeenLastCalledWith(expect.objectContaining({ actorKind: 'agency', actorId: null }));
    expect(m['touchStatus']).not.toHaveBeenCalled();
  });

  it('refuses bad ids, untracked pages and staff accounts', async () => {
    expect(await recordPing(ping({ visitId: 'x' }))).toEqual({ recorded: false, reason: 'ids' });
    expect(await recordPing(ping({ path: '/manage-user' }))).toEqual({ recorded: false, reason: 'page' });
    m['userType']!.mockResolvedValue(1);
    expect(await recordPing(ping())).toEqual({ recorded: false, reason: 'not_customer' });
    expect(m['upsertVisit']).not.toHaveBeenCalled();
  });

  it('can be switched off', async () => {
    process.env['ACTIVITY_TRACKING_ENABLED'] = 'false';
    try {
      expect(await recordPing(ping())).toEqual({ recorded: false, reason: 'disabled' });
    } finally {
      delete process.env['ACTIVITY_TRACKING_ENABLED'];
    }
  });
});

describe('timeline maths', () => {
  const views = [
    // newest first, as the repository returns them
    { visit_id: 'v3', activity_id: 'a2', path: '/history', label: 'History', started_at: 5000, last_seen_at: 5060, actor_kind: 'admin' as const, actor_id: 7 },
    { visit_id: 'v2', activity_id: 'a1', path: '/campaign', label: 'Campaigns', started_at: 1100, last_seen_at: 1400, actor_kind: 'owner' as const, actor_id: null },
    { visit_id: 'v1', activity_id: 'a1', path: '/dashboard', label: 'Dashboard', started_at: 1000, last_seen_at: 1090, actor_kind: 'owner' as const, actor_id: null },
  ];

  it('groups visits by sitting and actor, pages oldest first', () => {
    const s = buildSittings(views, new Map([[7, 'Ana Admin']]));
    expect(s).toHaveLength(2);
    expect(s[0]).toMatchObject({ actor: { kind: 'admin', name: 'Ana Admin' }, seconds: 60 });
    expect(s[1]).toMatchObject({ started_at: 1000, ended_at: 1400, seconds: 390 });
    expect(s[1]!.pages.map((p) => p.label)).toEqual(['Dashboard', 'Campaigns']);
  });

  it('counts only the customer’s own time', () => {
    expect(ownerSecondsSince(views, 6000, 86_400)).toBe(390);
    expect(ownerSecondsSince(views, 6000, 4_950)).toBe(300);
  });
});

describe('overview', () => {
  it('splits active now (2 minutes) from recent and names the current page', async () => {
    m['listActiveSince']!.mockResolvedValue([
      { user_id: 1, last_seen_at: 9_990, last_seen_path: '/dashboard', name: 'Sam', email: 's@x', seller_name: null, company_name: 'Acme', brand_names: null, user_type: 3 },
      { user_id: 2, last_seen_at: 5_000, last_seen_path: '/history', name: null, email: 'b@x', seller_name: 'BrandB', company_name: null, brand_names: null, user_type: 2 },
    ]);
    m['liveOwnerVisits']!.mockResolvedValue([
      { user_id: 1, path: '/campaign', label: 'Campaigns', started_at: 9_900, last_seen_at: 9_990 },
    ]);
    const d = await overview({ since: '24h', now: 10_000 });
    expect(m['liveOwnerVisits']).toHaveBeenCalledWith([1], 10_000 - 120);
    expect(d.active_now).toHaveLength(1);
    expect(d.active_now[0]).toMatchObject({ brand: 'Acme', current_page: { label: 'Campaigns', seconds: 90 } });
    expect(d.recent[0]).toMatchObject({ name: 'b@x', brand: 'BrandB', user_type: 'Agency', current_page: { label: 'History' } });
  });
});

describe('purgeExpired', () => {
  it('deletes in chunks until a short pass', async () => {
    m['deleteOlderThan']!.mockResolvedValueOnce(5000).mockResolvedValueOnce(12);
    expect(await purgeExpired(100 * 86_400)).toBe(5012);
    expect(m['deleteOlderThan']).toHaveBeenCalledWith(10 * 86_400, 5000);
  });
});
