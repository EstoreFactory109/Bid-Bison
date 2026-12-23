import { describe, it, expect } from 'vitest';
import { deckModel, chunkOf, FINDINGS_PER_SLIDE } from '../../utils/ppc-audit-deck.util.js';
import { renderPpcAuditDeck } from '../../services/ppc-audit-deck.service.js';
import type { PpcAudit } from '../../services/ppc-audit.service.js';

const money = (n: number) => `$${n.toFixed(2)}`;
const finding = (n: number) => ({ severity: 'high' as const, section: 'waste' as const, title: `F${n}`, detail: 'd', action: 'a' });

function audit(over: Partial<PpcAudit> = {}): PpcAudit {
  return {
    kpis: { now: { spend: 100, sales: 400, orders: 12, acos: 25 }, prior: { spend: 80, sales: 300, orders: 9, acos: 26.7 }, store_sales: null, tacos: null },
    period: { from: '2026-11-16', to: '2026-12-15' }, prior_period: { from: '2026-10-17', to: '2026-11-15' },
    findings: [], wasted_terms: null, branded: null, match_types: [], budgets_today: null, organic: null,
    top_campaigns: [], worst_acos_campaigns: [], unavailable: [],
    ...over,
  } as unknown as PpcAudit;
}

describe('deckModel', () => {
  it('starts with title and KPIs and ends with notes', () => {
    const s = deckModel(audit(), 'Acme', money);
    expect(s[0]).toMatchObject({ kind: 'title' });
    expect(s[1]).toMatchObject({ kind: 'kpis' });
    expect(s[s.length - 1]).toMatchObject({ kind: 'text', title: 'Notes' });
  });

  it('says so when nothing crossed a threshold', () => {
    const s = deckModel(audit(), '', money);
    expect(s[2]).toMatchObject({ kind: 'text', title: 'What the audit found' });
  });

  it('splits findings three to a slide and numbers the slides', () => {
    const s = deckModel(audit({ findings: [1, 2, 3, 4, 5, 6, 7].map(finding) }), '', money).filter((x) => x.kind === 'findings');
    expect(s).toHaveLength(3);
    expect(s.map((x) => (x.kind === 'findings' ? x.items.length : 0))).toEqual([FINDINGS_PER_SLIDE, FINDINGS_PER_SLIDE, 1]);
    expect(s[0]!.title).toBe('What the audit found (1 of 3)');
  });

  it('turns an empty worst-budgets list into a text slide and shortens long names in a table', () => {
    const none = deckModel(audit({ budgets_today: { out: 0, will_run_out: 0, near: 0, campaigns: 4, worst: [] } as never }), '', money);
    expect(none.find((x) => x.title.startsWith('Budgets today'))).toMatchObject({ kind: 'text' });
    const some = deckModel(audit({ budgets_today: { out: 1, will_run_out: 0, near: 0, campaigns: 4, worst: [{ campaign: 'x'.repeat(80), used_pct: 100, runs_out_at: '2026-12-16T14:30:00Z' }] } as never }), '', money);
    const t = some.find((x) => x.title.startsWith('Budgets today'));
    expect(t).toMatchObject({ kind: 'table' });
    if (t?.kind === 'table') {
      expect(t.rows[0]![0]!.length).toBeLessThanOrEqual(52);
      expect(t.rows[0]![2]).toBe('14:30 UTC');
    }
  });

  it('names what could not be read in the notes', () => {
    const s = deckModel(audit({ unavailable: [{ section: 'search terms', reason: 'timed out' }] }), '', money);
    const notes = s[s.length - 1];
    expect(notes!.kind === 'text' && notes.lines[0]).toContain('search terms (timed out)');
  });
});

describe('chunkOf', () => {
  it('chunks', () => expect(chunkOf([1, 2, 3, 4, 5], 2)).toEqual([[1, 2], [3, 4], [5]]));
});

describe('renderPpcAuditDeck', () => {
  it('produces a pptx (zip) file', async () => {
    const buf = await renderPpcAuditDeck(audit({ findings: [1, 2, 3, 4].map(finding) }), 'Acme');
    expect(buf.subarray(0, 2).toString()).toBe('PK');
    expect(buf.length).toBeGreaterThan(10000);
  }, 30000);
});
