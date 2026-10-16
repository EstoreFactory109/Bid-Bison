/**
 * B Mate's safety rails, without a database or the model:
 *   - every tool is either a read or a write, and every write has a prepare AND an execute
 *     (so the model's call can only ever PROPOSE a change);
 *   - a finished change is described from Amazon's real per-item result.
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../config/db.js', () => ({ pool: { query: vi.fn() } }));

const { BMATE_TOOLS, bmateReadTools, bmateWriteTools, outcomeLine, toolKind, cleanQuestion } = await import('../../services/bmate-tools.service.js');

describe('B Mate tools', () => {
  it('has unique names and a handler for each, writes split into prepare + execute', () => {
    const names = BMATE_TOOLS.map((t) => t.name);
    expect(new Set(names).size).toBe(names.length);
    for (const t of BMATE_TOOLS) {
      if (t.kind === 'read') expect(typeof bmateReadTools[t.name]).toBe('function');
      else if (t.kind === 'ask') expect(t.name).toBe('ask_admin');
      else {
        expect(typeof bmateWriteTools[t.name]?.prepare).toBe('function');
        expect(typeof bmateWriteTools[t.name]?.execute).toBe('function');
      }
    }
    expect(toolKind('change_keyword_bids')).toBe('write');
    expect(toolKind('list_campaigns')).toBe('read');
    expect(toolKind('drop_table')).toBeNull();
  });

  it('every change tool says it only proposes, so the model never claims it is done', () => {
    for (const t of BMATE_TOOLS.filter((x) => x.kind === 'write')) {
      expect(t.description).toMatch(/Propose/);
    }
  });
});

describe('outcomeLine', () => {
  it('reports what Amazon accepted, not what was attempted', () => {
    expect(outcomeLine({ affected_count: 3, failed_count: 0, actions: [] })).toEqual({ ok: true, text: 'Done. 3 change(s) applied on Amazon.' });
    expect(outcomeLine({ affected_count: 0, failed_count: 2, actions: [{ status: 'failed', error: 'INVALID_ARGUMENT' }] }))
      .toEqual({ ok: false, text: 'Amazon did not accept it: INVALID_ARGUMENT' });
    expect(outcomeLine({ affected_count: 2, failed_count: 1, actions: [{ status: 'failed', error: 'X' }] }).text).toMatch(/2 done, 1 not accepted/);
  });
});

describe('B Mate writing rules', () => {
  it('tells the model never to use em or en dashes', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../../services/bmate.service.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/Never use the em dash or en dash character/);
  });
});

describe('ask_admin, questions with clickable options', () => {
  it('keeps 2 to 4 distinct, short options', () => {
    const q = cleanQuestion({
      question: 'Which campaign should get the new budget?',
      options: [{ label: 'Shoes Auto', description: 'spends the most' }, { label: 'shoes auto' }, { label: 'Brand Exact' }, { label: 'A' }, { label: 'B' }, { label: 'C' }],
    });
    expect(q.options.map((o) => o.label)).toEqual(['Shoes Auto', 'Brand Exact', 'A', 'B']);
    expect(q.multi_select).toBe(false);
  });

  it('refuses a question without real choices', () => {
    expect(() => cleanQuestion({ question: 'Which one?', options: [{ label: 'Only' }] })).toThrow(/at least 2/);
    expect(() => cleanQuestion({ question: '', options: [{ label: 'A' }, { label: 'B' }] })).toThrow();
  });
});

describe('B Mate scope', () => {
  it('tells the model to refuse anything outside this account and Bid Bison', async () => {
    const src = (await import('node:fs')).readFileSync(new URL('../../services/bmate.service.ts', import.meta.url), 'utf8');
    expect(src).toMatch(/ONLY this seller's Amazon advertising/);
    expect(src).toMatch(/ASK with the ask_admin tool/);
  });
});
