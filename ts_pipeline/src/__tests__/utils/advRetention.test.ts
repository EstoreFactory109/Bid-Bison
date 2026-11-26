/** Sponsored Brands days older than Amazon keeps are not requested (Nov 2026). */
import { describe, it, expect } from 'vitest';
import { advRetentionDays, beyondAdvRetention, RETENTION_LIMITED_TYPES } from '../../utils/advRetention';

describe('Ads report retention', () => {
  it('knows Sponsored Brands keeps 60 days, in both spellings', () => {
    expect(advRetentionDays('SPONSORED_BRANDS')).toBe(60);
    expect(advRetentionDays('sponsoredBrandsVideo')).toBe(60);
    expect(advRetentionDays('SPONSORED_PRODUCTS')).toBeNull();
  });

  it('matches Amazon: on 26 Nov the first day kept is 27 Sep', () => {
    expect(beyondAdvRetention('SPONSORED_BRANDS', '2026-09-26', '2026-11-26')).toBe(true);
    expect(beyondAdvRetention('SPONSORED_BRANDS', '2026-09-27', '2026-11-26')).toBe(false);
  });

  it('leaves other ad products and unreadable dates alone', () => {
    expect(beyondAdvRetention('SPONSORED_PRODUCTS', '2026-01-01', '2026-11-26')).toBe(false);
    expect(beyondAdvRetention('SPONSORED_BRANDS', '20260901', '2026-11-26')).toBe(false);
    expect(beyondAdvRetention('SPONSORED_BRANDS', null, '2026-11-26')).toBe(false);
  });
});

describe('RETENTION_LIMITED_TYPES', () => {
  it('lists only the Sponsored Brands spellings, so SP and SD edge days are not ranked first', () => {
    expect([...RETENTION_LIMITED_TYPES].sort()).toEqual(['SPONSORED_BRANDS', 'SPONSORED_BRANDS_VIDEO', 'sponsoredBrands', 'sponsoredBrandsVideo'].sort());
    expect(RETENTION_LIMITED_TYPES).not.toContain('SPONSORED_PRODUCTS');
    expect(RETENTION_LIMITED_TYPES).not.toContain('SPONSORED_DISPLAY');
  });
});
