/**
 * "Is this converting search term already targeted?": already_targeted only with evidence,
 * not_found only from a complete and recent keyword list, unknown otherwise. Where a keyword
 * or negative sits (campaign, ad group) matters.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));

import type { TargetingInput } from '../../services/search-term-targeting.service.js';
const { classifyTerms, mirrorProblem, TARGETING_STALE_HOURS } = await import('../../services/search-term-targeting.service.js');

const now = 2_000_000_000;
const fresh = { at: now - 3600, rows: 500 };
const src = (campaign_id: string, ad_group_id = 'ag1') => ({ campaign_id, ad_group_id });
const input = (o: Partial<TargetingInput> = {}): TargetingInput => ({
  exactText: [], phraseBroad: [], negatives: [], mirror: fresh,
  productTargets: [], negatedAsins: [], productMirror: fresh, asinCheckable: true, ...o,
});
const one = (term: string, i: TargetingInput, sources = [src('c1')]) => classifyTerms([{ term, sources }], i, now).get(term)!;

describe('classifyTerms', () => {
  it('an exact keyword with the same text is already targeted, and says where', () => {
    const r = one('red shoes', input({ exactText: [{ text: 'red shoes', match_type: 'EXACT', campaign_id: 'c1', ad_group_id: 'ag1', state: 'ENABLED' }] }));
    expect(r).toMatchObject({ status: 'already_targeted', targeted_in_source_campaign: true, targeted_in: [{ campaign_id: 'c1', match_type: 'EXACT' }] });
  });

  it('a phrase keyword with the same text counts too', () => {
    const r = one('red shoes', input({ exactText: [{ text: 'red shoes', match_type: 'PHRASE', campaign_id: 'c1', ad_group_id: 'ag1' }] }));
    expect(r.status).toBe('already_targeted');
    expect(r.targeted_in[0]!.match_type).toBe('PHRASE');
  });

  it('case and spacing do not matter; words do', () => {
    const i = input({ exactText: [{ text: '  Red   SHOES ', match_type: 'EXACT', campaign_id: 'c1', ad_group_id: 'ag1' }] });
    expect(one('red shoes', i).status).toBe('already_targeted');
    expect(one('red shoe', i).status).toBe('not_found');
  });

  it('a keyword in another campaign is reported as elsewhere, not in the source campaign', () => {
    const r = one('red shoes', input({ exactText: [{ text: 'red shoes', match_type: 'EXACT', campaign_id: 'c9', ad_group_id: 'ag9' }] }), [src('c1')]);
    expect(r).toMatchObject({ status: 'already_targeted', targeted_in_source_campaign: false, targeted_in: [{ campaign_id: 'c9' }] });
  });

  it('archived keywords do not count', () => {
    expect(one('red shoes', input({ exactText: [{ text: 'red shoes', match_type: 'EXACT', campaign_id: 'c1', ad_group_id: 'ag1', state: 'ARCHIVED' }] })).status).toBe('not_found');
  });

  it('phrase and broad keywords inside the term are "may match", never "targeted"', () => {
    const r = one('buy red shoes now', input({ phraseBroad: [
      { text: 'red shoes', match_type: 'PHRASE', campaign_id: 'c1', ad_group_id: 'ag1' },
      { text: 'shoes buy', match_type: 'BROAD', campaign_id: 'c1', ad_group_id: 'ag1' },
      { text: 'shoes red', match_type: 'PHRASE', campaign_id: 'c1', ad_group_id: 'ag1' },
    ] }));
    expect(r.status).toBe('not_found');
    expect(r.may_match_via).toEqual({ phrase: 1, broad: 1 });
    // Over the scan cap (null) it is not reported at all.
    expect(one('buy red shoes', input({ phraseBroad: null })).may_match_via).toBeNull();
  });

  it('negatives: an exact negative in the source ad group or campaign blocks it; one elsewhere does not', () => {
    const neg = (o: Record<string, string>) => ({ text: 'red shoes', match_type: 'NEGATIVE_EXACT', level: 'AD_GROUP', campaign_id: 'c1', ad_group_id: 'ag1', ...o });
    expect(one('red shoes', input({ negatives: [neg({})] })).blocked_in_source).toHaveLength(1);
    expect(one('red shoes', input({ negatives: [neg({ level: 'CAMPAIGN', ad_group_id: '' })] })).blocked_in_source).toHaveLength(1);
    expect(one('red shoes', input({ negatives: [neg({ ad_group_id: 'ag2' })] })).blocked_in_source).toHaveLength(0);
    expect(one('red shoes', input({ negatives: [neg({ campaign_id: 'c2' })] })).blocked_in_source).toHaveLength(0);
    // A phrase negative inside the term blocks it too.
    expect(one('cheap red shoes', input({ negatives: [neg({ text: 'red shoes', match_type: 'NEGATIVE_PHRASE' })] })).blocked_in_source).toHaveLength(1);
    // Negatives that could not be read: nothing claimed, and it says so.
    expect(one('red shoes', input({ negatives: null }))).toMatchObject({ blocked_in_source: [], blocked_checked: false });
  });

  it('incomplete targeting data gives unknown, never not_found', () => {
    expect(one('red shoes', input({ mirror: null }))).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/could not be read/) });
    expect(one('red shoes', input({ mirror: { at: null, rows: 0 } })).reason).toMatch(/No keyword list has been synced/);
    expect(one('red shoes', input({ mirror: { at: now - (TARGETING_STALE_HOURS + 24) * 3600, rows: 9 } })).reason).toMatch(/too old/);
    expect(one('red shoes', input({ exactText: null })).status).toBe('unknown');
    // Evidence still wins over an old list.
    expect(one('red shoes', input({ mirror: null, exactText: [{ text: 'red shoes', match_type: 'EXACT', campaign_id: 'c1', ad_group_id: 'ag1' }] })).status).toBe('already_targeted');
  });

  it('an ASIN term is checked against product targets, not keywords', () => {
    const asin = 'b0c1x2y3z4';
    const i = input({ productTargets: [{ asin: 'B0C1X2Y3Z4', campaign_id: 'c1', ad_group_id: 'ag1' }] });
    expect(one(asin, i)).toMatchObject({ status: 'already_targeted', targeted_in: [{ match_type: 'PRODUCT' }] });
    expect(one(asin, input())).toMatchObject({ status: 'not_found' });
    expect(one(asin, input({ asinCheckable: false }))).toMatchObject({ status: 'unknown', reason: expect.stringMatching(/Sponsored Brands/) });
  });

  it('the same term listed twice gets the same answer', () => {
    const i = input({ exactText: [{ text: 'red shoes', match_type: 'EXACT', campaign_id: 'c1', ad_group_id: 'ag1' }] });
    const m = classifyTerms([{ term: 'red shoes', sources: [src('c1')] }, { term: 'red shoes', sources: [src('c2')] }], i, now);
    expect(m.size).toBe(1);
    expect(m.get('red shoes')!.status).toBe('already_targeted');
  });

  it('mirrorProblem is null for a fresh, non-empty list', () => {
    expect(mirrorProblem(fresh, now)).toBeNull();
  });
});
