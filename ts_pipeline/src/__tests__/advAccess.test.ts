import { describe, expect, it } from 'vitest';
import { isProfileAccessLost } from '../utils/advAccess';

describe('login lost access to the ad profile', () => {
  it("Amazon's two wordings, on 401/403 only", () => {
    expect(isProfileAccessLost(401, { message: 'Unauthorized exception while handling 3P Request: Customer: AO8 does not have access to profile: 788 for advertiser: AGF' })).toBe(true);
    expect(isProfileAccessLost(401, { code: 'UNAUTHORIZED', details: 'Not authorized to access this advertiser' })).toBe(true);
    expect(isProfileAccessLost(403, 'customer does not have access to profile 1')).toBe(true);
  });
  it('other refusals are not this', () => {
    expect(isProfileAccessLost(400, { message: 'does not have access to profile' })).toBe(false);
    expect(isProfileAccessLost(401, { message: 'does not have access to adProduct SPONSORED_DISPLAY' })).toBe(false);
    expect(isProfileAccessLost(undefined, 'does not have access to profile')).toBe(false);
  });
});
