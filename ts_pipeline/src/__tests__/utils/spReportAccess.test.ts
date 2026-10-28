/**
 * Tests for utils/spReportAccess — remembering which SP-API report types Amazon
 * refuses (401/403) for a seller's connection, so the requester stops asking
 * every day and the backend can read why a report never arrives.
 */

import { describe, expect, it } from 'vitest';
import {
  ACCESS_DENIED_NOTE_PREFIX, ACCESS_DENIED_RECHECK_HOURS,
  accessDeniedNote, clearDenial, parseAccessMap, recordDenial, serializeAccessMap,
  shouldAskAmazon, tokenFingerprint,
} from '../../utils/spReportAccess';

const ST = 'GET_SALES_AND_TRAFFIC_REPORT';
const T0 = 1_761_000_000;

describe('recordDenial / shouldAskAmazon: once a day, or right after a reconnect', () => {
  const fp = tokenFingerprint('Atzr|token-A');

  it('records the role, the times and the token it refused', () => {
    const m = recordDenial({}, ST.toLowerCase(), { status: 403, tokenFp: fp, nowSec: T0, amazon: '{"errors":[]}' });
    const e = m[ST]!;
    expect(e.role).toBe('Brand Analytics');
    expect(e.status).toBe(403);
    expect(e.first_denied_at).toBe(T0);
    expect(e.last_denied_at).toBe(T0);
    expect(e.next_check_at).toBe(T0 + ACCESS_DENIED_RECHECK_HOURS * 3600);
    expect(e.denials).toBe(1);
    expect(e.token_fp).toBe(fp);
  });

  it('does not ask Amazon again before next_check_at with the same token', () => {
    const e = recordDenial({}, ST, { status: 403, tokenFp: fp, nowSec: T0, amazon: '' })[ST];
    expect(shouldAskAmazon(e, fp, T0 + 3600)).toBe(false);
    expect(shouldAskAmazon(e, fp, e!.next_check_at)).toBe(true);
  });

  it('asks again at once when the seller has reconnected (new refresh token)', () => {
    const e = recordDenial({}, ST, { status: 403, tokenFp: fp, nowSec: T0, amazon: '' })[ST];
    expect(shouldAskAmazon(e, tokenFingerprint('Atzr|token-B'), T0 + 60)).toBe(true);
  });

  it('asks when nothing is recorded', () => {
    expect(shouldAskAmazon(undefined, fp, T0)).toBe(true);
  });

  it('a repeat refusal keeps first_denied_at and counts; a new token starts a new streak', () => {
    let m = recordDenial({}, ST, { status: 403, tokenFp: fp, nowSec: T0, amazon: '' });
    m = recordDenial(m, ST, { status: 403, tokenFp: fp, nowSec: T0 + 86_400, amazon: '' });
    expect(m[ST]!.first_denied_at).toBe(T0);
    expect(m[ST]!.last_denied_at).toBe(T0 + 86_400);
    expect(m[ST]!.denials).toBe(2);
    const fresh = recordDenial(m, ST, { status: 403, tokenFp: tokenFingerprint('new'), nowSec: T0 + 90_000, amazon: '' });
    expect(fresh[ST]!.first_denied_at).toBe(T0 + 90_000);
    expect(fresh[ST]!.denials).toBe(1);
  });

  it('a report type without a confirmed role gets role null', () => {
    const m = recordDenial({}, 'GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE', { status: 403, tokenFp: fp, nowSec: T0, amazon: '' });
    expect(m.GET_V2_SETTLEMENT_REPORT_DATA_FLAT_FILE!.role).toBeNull();
  });
});

describe('storage round trip', () => {
  it('clearDenial removes one report type, and an empty map is stored as NULL', () => {
    const m = recordDenial({}, ST, { status: 403, tokenFp: 'x', nowSec: T0, amazon: '' });
    expect(serializeAccessMap(m)).not.toBeNull();
    expect(serializeAccessMap(clearDenial(m, ST.toLowerCase()))).toBeNull();
  });

  it('parseAccessMap round-trips and upper-cases keys', () => {
    const m = recordDenial({}, ST, { status: 403, tokenFp: 'x', nowSec: T0, amazon: '' });
    const raw = JSON.stringify({ get_sales_and_traffic_report: m[ST] });
    expect(parseAccessMap(raw)[ST]).toEqual(m[ST]);
  });

  it('anything unreadable reads as "nothing refused"', () => {
    expect(parseAccessMap(null)).toEqual({});
    expect(parseAccessMap('')).toEqual({});
    expect(parseAccessMap('not json')).toEqual({});
    expect(parseAccessMap('[1,2]')).toEqual({});
  });

  it('tokenFingerprint is short and does not contain the token', () => {
    const fp = tokenFingerprint('Atzr|SECRET');
    expect(fp).toMatch(/^[0-9a-f]{12}$/);
    expect(fp).not.toContain('SECRET');
  });
});

describe('accessDeniedNote', () => {
  it('starts with the marker the backend can match on', () => {
    expect(accessDeniedNote('advice', 'body', false).startsWith(ACCESS_DENIED_NOTE_PREFIX)).toBe(true);
    expect(accessDeniedNote('advice', 'body', false)).toContain('Amazon: body');
    expect(accessDeniedNote('advice', 'body', true)).toContain('not re-sent');
  });
});
