import { describe, expect, it } from 'vitest';
import { HISTORY_KINDS, historyKindSql, isHistoryKind, searchKinds } from '../../utils/history-kind.util.js';

describe('History type-of-change filter', () => {
  it('knows its kinds and nothing else', () => {
    expect(isHistoryKind('bid')).toBe(true);
    expect(isHistoryKind('bids; DROP')).toBe(false);
    expect(isHistoryKind(undefined)).toBe(false);
  });

  it('keeps negatives out of "added" and "state"', () => {
    expect(historyKindSql('added')).toContain(`entity_type NOT IN ('negative_keyword','negative_target')`);
    expect(historyKindSql('state')).toContain(`entity_type NOT IN ('negative_keyword','negative_target')`);
  });

  it('"other" is every change no named kind covers', () => {
    const other = historyKindSql('other');
    for (const k of HISTORY_KINDS.filter((x) => x !== 'other')) expect(other).toContain(historyKindSql(k));
    expect(other.startsWith('NOT (')).toBe(true);
  });

  it('reads change-type words in a search', () => {
    expect(searchKinds('blocked')).toEqual(['negative']);
    expect(searchKinds('Negative keywords')).toEqual(['negative']);
    expect(searchKinds('budget paused')).toEqual(['budget', 'state']);
    expect(searchKinds('pokemon box')).toEqual([]);
  });
});
