/**
 * Stock per SKU for the stock rule (That Mouse UK, Dec 2026: an FBA SKU at 0 beside a
 * merchant-fulfilled SKU with 13 units).
 */
import { describe, expect, it } from 'vitest';
import { adPauseBlock, multiOfferStock, skuStockText, type SkuStock } from '../../utils/inventory-guard.util.js';

const fba = (qty: number | null, o: Partial<SkuStock> = {}): SkuStock => ({ sku: 'TMF-KR-SCARLETEXBOX', channel: 'FBA', qty, source: 'FBA Manage Inventory report', asOf: '2026-12-14', ...o });
const fbm = (qty: number | null, o: Partial<SkuStock> = {}): SkuStock => ({ sku: 'FBM-TMF-KR-SCARLETEXBOX', channel: 'FBM', qty, source: 'listings report', ...o });

describe('skuStockText', () => {
  it('names the SKU, how it is fulfilled and its own units', () => {
    expect(skuStockText(fba(0))).toBe('SKU TMF-KR-SCARLETEXBOX (FBA): 0 units, per the FBA Manage Inventory report');
    expect(skuStockText(fbm(1))).toBe('SKU FBM-TMF-KR-SCARLETEXBOX (merchant fulfilled): 1 unit, per the listings report');
    expect(skuStockText(fbm(null, { source: 'its listing carries no quantity' }))).toBe('SKU FBM-TMF-KR-SCARLETEXBOX (merchant fulfilled): stock unknown, its listing carries no quantity');
  });
});

describe('multiOfferStock', () => {
  it('is null for an FBA-only product: the FBA reports\' ASIN figure stays', () => {
    expect(multiOfferStock([fba(0), fba(5, { sku: 'B' })])).toBeNull();
    expect(multiOfferStock([])).toBeNull();
  });

  it('adds the merchant-fulfilled units to the FBA ones', () => {
    const r = multiOfferStock([fba(0), fbm(13)]);
    expect(r).toMatchObject({ qty: 13, asOf: '2026-12-14' });
    expect((r as { source: string }).source).toContain('SKU FBM-TMF-KR-SCARLETEXBOX (merchant fulfilled): 13 units');
  });

  it('counts only the known SKUs, and is unknown when none is known', () => {
    expect(multiOfferStock([fba(0), fbm(null)])).toMatchObject({ qty: 0 });
    expect(multiOfferStock([fba(null), fbm(null)])).toMatchObject({ unknown: expect.stringContaining('no SKU of this product') });
  });

  it('carries units being received at Amazon', () => {
    expect(multiOfferStock([fba(2, { receiving: 30 }), fbm(1)])).toMatchObject({ qty: 3, receiving: 30 });
  });
});

describe('adPauseBlock', () => {
  const skus = [fba(0), fbm(13)];
  it('lets an ad be paused when its own SKU has a figure', () => {
    expect(adPauseBlock('TMF-KR-SCARLETEXBOX', skus)).toBeNull();
    expect(adPauseBlock('fbm-tmf-kr-scarletexbox', skus)).toBeNull();
  });

  it('keeps an ad running whose own SKU has no figure', () => {
    expect(adPauseBlock('FBM-TMF-KR-SCARLETEXBOX', [fba(0), fbm(null, { source: 'its listing carries no quantity' })])).toContain('stock unknown');
    expect(adPauseBlock('OLD-SKU', skus)).toContain('SKU OLD-SKU is in neither');
    expect(adPauseBlock(undefined, skus)).toContain('not known');
  });

  it('follows the product figure as before when nothing per SKU is known, or the product is FBA only', () => {
    expect(adPauseBlock('ANY', [])).toBeNull();
    expect(adPauseBlock(undefined, [fba(0)])).toBeNull();
  });
});
