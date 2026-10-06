/**
 * A revoked Amazon grant must be noticed, not swallowed.
 *
 * `invalid_grant` was classified as a "benign" token-refresh failure: logged at debug —
 * invisible at the default level — and otherwise ignored. Nothing flagged the credential,
 * nothing emailed the seller, nothing told the team. The account stopped syncing, running
 * rules and fetching reports, and the first anyone heard of it was a raw Amazon error on a
 * page, which says nothing about what to do.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isRevokedGrant } from '../../workers/token-refresh.worker.js';

const here = dirname(fileURLToPath(import.meta.url));
const src = (p: string) => readFileSync(join(here, '../../', p), 'utf8');

describe('isRevokedGrant', () => {
  it('recognises the real Amazon response', () => {
    expect(isRevokedGrant(
      'Advertising token refresh failed: HTTP 400: {"error_description":"The request has an ' +
      'invalid grant parameter : refresh_token. User may have revoked or didn\'t grant the ' +
      'permission.","error":"invalid_grant"}',
    )).toBe(true);
  });

  it('does not fire on failures that recover by themselves', () => {
    for (const msg of ['HTTP 503 Service Unavailable', 'ETIMEDOUT', 'invalid_client', 'Token refresh HTTP 401']) {
      expect(isRevokedGrant(msg), msg).toBe(false);
    }
  });
});

describe('the revoked-grant path is wired, not just defined', () => {
  const worker = src('workers/token-refresh.worker.ts');

  it('flags the credential when the grant is refused', () => {
    expect(worker).toMatch(/if \(isRevokedGrant\(message\)\)/);
    expect(worker).toContain('markReconnectRequired');
  });

  it('only notifies once, by latching on the column itself', () => {
    // The refresh runs hourly. Without the latch the same seller is emailed every hour for
    // as long as the grant stays revoked, which is how an alert becomes one people filter.
    expect(worker).toMatch(/WHERE id = \? AND reconnect_required_at IS NULL/);
    expect(worker).toContain('if (!res.affectedRows) return;');
  });

  it('clears the flag as soon as a refresh succeeds again', () => {
    expect(worker).toMatch(/SET credential_details = \?, reconnect_required_at = NULL/);
  });

  it('re-authorising clears it too', () => {
    // Otherwise a seller who reconnects keeps the warning until the next hourly refresh.
    expect(src('repositories/user-setting.repository.ts')).toContain('reconnect_required_at = NULL');
  });
});
