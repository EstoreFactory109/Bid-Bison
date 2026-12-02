import { describe, it, expect } from 'vitest';
import { targetingRowKeys } from '../../modules/pages/dashboard/lib/targeting-rows';

describe('targetingRowKeys', () => {
  it('lists SB and SD beside the SP match types, in a fixed order', () => {
    const block = {
      total_ad_spends: { Exact: 10, SB: 5, Broad: 2, SD: 1, Auto: 3, PAT: 4, Phrase: 6 },
      total_ad_sales: { Exact: 40, SB: 0, Broad: 0, SD: 2, Auto: 9, PAT: 8, Phrase: 7 },
    };
    expect(targetingRowKeys(block)).toEqual(['Auto', 'PAT', 'Phrase', 'Exact', 'Broad', 'SB', 'SD']);
  });

  it('leaves out a type with no spend and no sales, keeps one with sales only', () => {
    const block = {
      total_ad_spends: { Exact: 10, SB: 0, SD: 0, ST: 0 },
      total_ad_sales: { Exact: 0, SB: 0, SD: 12 },
    };
    expect(targetingRowKeys(block)).toEqual(['Exact', 'SD']);
  });

  it('puts unknown labels last and copes with no data', () => {
    expect(targetingRowKeys({ total_ad_spends: { Other: 1, Exact: 1 } })).toEqual(['Exact', 'Other']);
    expect(targetingRowKeys(undefined)).toEqual([]);
    expect(targetingRowKeys({})).toEqual([]);
  });
});
