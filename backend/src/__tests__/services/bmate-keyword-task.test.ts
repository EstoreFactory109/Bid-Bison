import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));
const { keywordTaskSummary } = await import('../../services/bmate-keyword-task.service.js');

describe('keyword task summary', () => {
  it('names each group with its best keywords, failed groups plainly, and what comes next', () => {
    const picks = Array.from({ length: 10 }, (_, i) => ({ keyword: `kw ${i}`, match_type: 'PHRASE', bid: 0.5, from: 'amazon' }));
    const text = keywordTaskSummary([
      { group: 1, name: 'jeep soft top', asins: ['A', 'B'], picks },
      { group: 2, name: 'dog bed', asins: ['C'], picks: [], unavailable: true },
    ], 3, 1, (n) => `$${n.toFixed(2)}`);
    expect(text).toContain('3 product(s) in 2 group(s)');
    expect(text).toContain('1 smaller group(s) were not looked at');
    expect(text).toContain('**Group 1: jeep soft top** (2 products)');
    expect(text).toContain('- "kw 0" phrase $0.50');
    expect(text).toContain('- and 2 more');
    expect(text).toContain('Keywords could not be fetched for this group.');
    expect(text).toContain('nothing is created without your Confirm');
    expect(text).not.toContain('—');
  });
});
