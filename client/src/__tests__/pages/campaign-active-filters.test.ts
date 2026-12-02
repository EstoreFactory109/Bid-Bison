import { describe, expect, it } from 'vitest';
import { activeFilterChips, showingLine } from '../../modules/pages/campaign-management/campaign-list/lib/active-filters';

describe('campaign list active filters', () => {
  it('names every search word and filter in plain words', () => {
    const chips = activeFilterChips(
      { campaign_name: ' All ', ad_type: 'SPONSORED_PRODUCTS', state: 'ARCHIVED', portfolio_id: '77', targeting_settings: 'T00020' },
      [{ attribute: 'ACoS', operator: '>', value: '30' }, { attribute: null, operator: null, value: '' }],
      [{ portfolioId: 77, name: 'Main' }]
    );
    expect(chips.map((c) => c.label)).toEqual([
      'Search: All',
      'Type: Sponsored Products',
      'Status: Archived',
      'Portfolio: Main',
      'Targeting: Contextual',
      'ACoS > 30',
    ]);
    expect(chips[5]).toMatchObject({ key: 'metric', index: 0 });
  });

  it('no filters, no chips', () => {
    expect(activeFilterChips({ campaign_name: '', ad_type: null }, [])).toEqual([]);
    expect(activeFilterChips(null)).toEqual([]);
  });

  it('says how much of the account the list shows', () => {
    expect(showingLine(8, 1269)).toBe('Showing 8 of 1,269 campaigns');
    expect(showingLine(1, null)).toBe('Showing 1 campaign');
  });
});
