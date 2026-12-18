/**
 * Tests for the marketplace-local date helper.
 *
 * WHAT WENT WRONG. order_report_data.purchase_date_n was derived with
 * toISOString(), i.e. the UTC calendar day. Every figure Amazon reports back to
 * a seller is bucketed by the MARKETPLACE's local day, so for a US account every
 * order placed after 5pm Pacific was filed under tomorrow. On one live account
 * that moved about $215 of a month's sales across the window edge — and it
 * shifts sales across the boundary of every date range the dashboard offers, so
 * no range agrees with Amazon exactly.
 *
 * The dates below are picked around real DST transitions, because the whole
 * point of an IANA zone over a fixed offset is that the offset changes.
 */

import { describe, expect, it } from 'vitest';
import { TIMEZONE_BY_MARKETPLACE, marketplaceDate } from '../../utils/marketplaceTimezone';

const US = 'ATVPDKIKX0DER';

describe('marketplaceDate — the day boundary', () => {
  it('files an evening Pacific order under the Pacific day, not the UTC one', () => {
    // 19:25 on the 7th in Los Angeles.
    expect(marketplaceDate('2026-08-08T02:25:14+00:00', US)).toBe('2026-08-07');
  });

  it('agrees with UTC when the order is placed mid-morning local time', () => {
    expect(marketplaceDate('2026-08-08T18:00:00+00:00', US)).toBe('2026-08-08');
  });

  it('handles the exact local midnight as the start of the new day', () => {
    // 07:00 UTC = 00:00 PDT.
    expect(marketplaceDate('2026-08-08T07:00:00+00:00', US)).toBe('2026-08-08');
  });

  it('puts one second before local midnight on the previous day', () => {
    expect(marketplaceDate('2026-08-08T06:59:59+00:00', US)).toBe('2026-08-07');
  });

  it('reads a timestamp with a Z the same as one with +00:00', () => {
    expect(marketplaceDate('2026-08-08T02:25:14Z', US))
      .toBe(marketplaceDate('2026-08-08T02:25:14+00:00', US));
  });

  it('respects a non-UTC offset in the timestamp itself', () => {
    // 09:00 at +07:00 is 02:00 UTC, which is 19:00 the previous day in LA.
    expect(marketplaceDate('2026-08-08T09:00:00+07:00', US)).toBe('2026-08-07');
  });
});

describe('marketplaceDate — daylight saving', () => {
  it('uses the summer offset in August (PDT, UTC-7)', () => {
    expect(marketplaceDate('2026-08-08T06:30:00Z', US)).toBe('2026-08-07');
  });

  it('uses the winter offset in January (PST, UTC-8)', () => {
    // 07:30 UTC is 23:30 the previous day under PST, but 00:30 the same day
    // under PDT — a fixed -7 offset would file this on the wrong day all winter.
    expect(marketplaceDate('2026-01-08T07:30:00Z', US)).toBe('2026-01-07');
  });

  it('tracks BST for the UK marketplace rather than sitting on UTC', () => {
    // 23:30 UTC in July is 00:30 the next day in British Summer Time.
    expect(marketplaceDate('2026-07-08T23:30:00Z', 'A1F83G8C2ARO7P')).toBe('2026-07-09');
  });

  it('matches UTC for the UK marketplace in winter, when GMT applies', () => {
    expect(marketplaceDate('2026-01-08T23:30:00Z', 'A1F83G8C2ARO7P')).toBe('2026-01-08');
  });
});

describe('marketplaceDate — timezones ahead of UTC', () => {
  it('files a late-evening UTC order under the next day in Tokyo', () => {
    expect(marketplaceDate('2026-08-08T22:00:00Z', 'A1VC38T7YXB528')).toBe('2026-08-09');
  });

  it('handles a half-hour offset — India is UTC+5:30', () => {
    // 18:45 UTC is 00:15 the next day in Kolkata.
    expect(marketplaceDate('2026-08-08T18:45:00Z', 'A21TJRUUN4KGV')).toBe('2026-08-09');
    expect(marketplaceDate('2026-08-08T18:15:00Z', 'A21TJRUUN4KGV')).toBe('2026-08-08');
  });

  it('handles Australia, which is ahead of UTC and has its own DST calendar', () => {
    expect(marketplaceDate('2026-08-08T20:00:00Z', 'A39IBJ37TRP1C6')).toBe('2026-08-09');
  });
});

describe('marketplaceDate — bad input', () => {
  it('returns null for an unparseable timestamp instead of the epoch', () => {
    // A wrong date reads like real data; a null is visibly missing.
    for (const bad of ['not a date', '', '0000-00-00 00:00:00', 'null']) {
      expect(marketplaceDate(bad, US)).toBeNull();
    }
  });

  it('falls back to the UTC day for a marketplace not in the map', () => {
    // Off by hours, which still beats dropping the date entirely.
    expect(marketplaceDate('2026-08-08T02:25:14Z', 'NOT_A_MARKETPLACE')).toBe('2026-08-08');
  });

  it('falls back to the UTC day for a blank marketplace id', () => {
    expect(marketplaceDate('2026-08-08T02:25:14Z', '')).toBe('2026-08-08');
  });

  it('always returns an ISO date or null, never a locale rendering', () => {
    for (const mid of Object.keys(TIMEZONE_BY_MARKETPLACE)) {
      expect(marketplaceDate('2026-08-08T12:00:00Z', mid)).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });
});

describe('TIMEZONE_BY_MARKETPLACE — contract with the backend copy', () => {
  /**
   * This map is duplicated from backend/src/utils/marketplace.data.ts, which is
   * authoritative. ts_pipeline is a separate deployable with no import path into
   * the backend, so the copy is pinned here the same way ADV_EVENT_MAP is in
   * pipeline-contract.test.ts. Update both sides together.
   */
  const EXPECTED: Record<string, string> = {
    'A2EUQ1WTGCTBG2': 'America/Los_Angeles',
    'ATVPDKIKX0DER':  'America/Los_Angeles',
    'A1AM78C64UM0Y8': 'America/Los_Angeles',
    'A2Q3Y263D00KWC': 'America/Sao_Paulo',
    'A1RKKUPIHCS9HS': 'Europe/Berlin',
    'A1F83G8C2ARO7P': 'Europe/London',
    'A13V1IB3VIYZZH': 'Europe/Berlin',
    'AMEN7PMS3EDWL':  'Europe/Brussels',
    'A28R8C7NBKEWEA': 'Europe/Dublin', // Ireland: ts_pipeline only until the backend map gains it
    'A1805IZSGTT6HS': 'Europe/Berlin',
    'A1PA6795UKMFR9': 'Europe/Berlin',
    'APJ6JRA9NG5V4':  'Europe/Berlin',
    'A2NODRKZP88ZB9': 'Europe/Stockholm',
    'AE08WJ6YKNBMC':  'Africa/Johannesburg',
    'A1C3SOZRARQ6R3': 'Europe/Warsaw',
    'ARBP9OOSHTCHU':  'Africa/Cairo',
    'A33AVAJ2PDY3EV': 'Europe/Istanbul',
    'A17E79C6D8DWNP': 'Asia/Riyadh',
    'A2VIGQ35RCS4UG': 'Asia/Dubai',
    'A21TJRUUN4KGV':  'Asia/Kolkata',
    'A19VAU5U5O7RUS': 'Asia/Singapore',
    'A39IBJ37TRP1C6': 'Australia/Sydney',
    'A1VC38T7YXB528': 'Asia/Tokyo',
  };

  it('carries exactly the backend map, marketplace for marketplace', () => {
    expect(TIMEZONE_BY_MARKETPLACE).toEqual(EXPECTED);
  });

  it('names no fixed-offset zone, which would ignore daylight saving', () => {
    for (const tz of Object.values(TIMEZONE_BY_MARKETPLACE)) {
      expect(tz).not.toMatch(/^(Etc\/|UTC|GMT)/);
      expect(tz).toContain('/');
    }
  });

  it('names only zones this runtime actually knows', () => {
    // An unknown zone makes Intl throw, and the helper would silently serve UTC
    // for that whole marketplace.
    for (const tz of Object.values(TIMEZONE_BY_MARKETPLACE)) {
      expect(() => new Intl.DateTimeFormat('en-US', { timeZone: tz })).not.toThrow();
    }
  });
});
