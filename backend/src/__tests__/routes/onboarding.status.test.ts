/**
 * resolveSpMarketplace — the marketplace GET /onboarding/status hands back so
 * the wizard can resume after a login wiped its localStorage.
 *
 * THE BUG THIS PINS. A seller who connected SP-API, closed the tab and came
 * back through the login page resumed at the Ads step with no marketplace. The
 * ad-profile filter then matched nothing, "Reconnect Advertising" sent them
 * back to the same empty step, and the forward-only wizard offered no way out.
 */

import { describe, expect, it } from 'vitest';
import { resolveSpMarketplace } from '../../routes/onboarding.routes.js';

describe('resolveSpMarketplace', () => {
  it('returns the SP-API credential marketplace with its stored name', () => {
    expect(resolveSpMarketplace([
      { credential_type: 'SP-API', marketplace_id: 'A1F83G8C2ARO7P', marketplace: 'United Kingdom' },
    ])).toEqual({ id: 'A1F83G8C2ARO7P', name: 'United Kingdom' });
  });

  it('ignores Advertising-API rows — the wizard is keyed on the SP marketplace', () => {
    expect(resolveSpMarketplace([
      { credential_type: 'Advertising-API', marketplace_id: 'ATVPDKIKX0DER', marketplace: 'USA' },
      { credential_type: 'SP-API', marketplace_id: 'A1F83G8C2ARO7P', marketplace: 'United Kingdom' },
    ])?.id).toBe('A1F83G8C2ARO7P');
  });

  it('takes the first SP-API row when there are several (rows come ordered by id)', () => {
    expect(resolveSpMarketplace([
      { credential_type: 'SP-API', marketplace_id: 'ATVPDKIKX0DER', marketplace: 'USA' },
      { credential_type: 'SP-API', marketplace_id: 'A1F83G8C2ARO7P', marketplace: 'United Kingdom' },
    ])?.id).toBe('ATVPDKIKX0DER');
  });

  it('falls back to the marketplace list for the name when the row has none', () => {
    expect(resolveSpMarketplace([
      { credential_type: 'SP-API', marketplace_id: 'ATVPDKIKX0DER', marketplace: null },
    ])).toEqual({ id: 'ATVPDKIKX0DER', name: 'USA' });
  });

  it('falls back to the raw id for a marketplace it does not know', () => {
    expect(resolveSpMarketplace([
      { credential_type: 'SP-API', marketplace_id: 'UNKNOWN123', marketplace: '' },
    ])).toEqual({ id: 'UNKNOWN123', name: 'UNKNOWN123' });
  });

  it('returns null with no SP-API credential, or one missing its marketplace', () => {
    expect(resolveSpMarketplace([])).toBeNull();
    expect(resolveSpMarketplace([{ credential_type: 'SP-API', marketplace_id: null }])).toBeNull();
  });
});
