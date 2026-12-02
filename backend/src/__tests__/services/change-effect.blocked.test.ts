/**
 * The History note under a blocked search term.
 *
 * That Mouse (UK, Dec 2026): "pokémon cards", blocked in ONE automatic campaign, read "In the
 * month before it was blocked it cost £2,152 for 710 orders". That was the term in 185 campaigns,
 * both spellings ("pokémon" / "pokemon", accent-insensitive match); in that campaign it was £34.
 * And the block was the second half of a move to a manual campaign, which the note never said.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: () => ({ query }) }));
vi.mock('../../repositories/autopilot.repository.js', () => ({ autopilotRepository: { getSettings: vi.fn(async () => null) } }));
vi.mock('../../repositories/advertising.repository.js', () => ({ advertisingRepository: {} }));

const { changeEffectService } = await import('../../services/change-effect.service.js');
import type { ChangeEventRow } from '../../repositories/change-event.repository.js';

const row = (over: Partial<ChangeEventRow> = {}): ChangeEventRow => ({
  id: 6029, marketplace_id: 'A1F83G8C2ARO7P', ad_type: 'SP', entity_type: 'negative_keyword', entity_id: 'n1',
  entity_label: 'pokémon cards', match_type: 'NEGATIVE_EXACT', campaign_id: 'auto1', campaign_name: 'Auto', ad_group_id: 'ag1',
  ad_group_name: null, field: 'created', old_value: null, new_value: null, source: 'harvest', source_id: 57, source_name: null,
  status: 'done', undo_of_id: null, undone_by_id: null, undone_at: null, created_at: 1795933263, ...over,
});

function answer(report: Record<string, unknown>, moved: Array<Record<string, unknown>>): void {
  query.mockImplementation(async (sql: string) => {
    if (String(sql).includes('FROM sp_search_term_report')) return [[report], null];
    if (String(sql).includes('JOIN change_events mv ON')) return [moved, null];
    return [[], null];
  });
}

beforeEach(() => query.mockReset());

describe('blocked search term effect', () => {
  it('counts the term in the campaign and ad group it was blocked in, accents kept', async () => {
    answer({ clicks: 16, spend: 1.7, sales: 12, orders: 1 }, []);
    const out = await changeEffectService.effectsFor('esf_db_x', 'A1F83G8C2ARO7P', [row({ id: 1 })]);
    const e = out.get(1)!;
    expect(e.kind).toBe('blocked');
    expect(e.scope).toBe('campaign');
    expect(e.before).toMatchObject({ spend: 1.7, orders: 1, days: 30 });
    expect(e.moved_to).toBeNull();
    const [sql, params] = query.mock.calls.find(([q]) => String(q).includes('sp_search_term_report'))!;
    expect(sql).toContain('CAST(LOWER(search_term) AS BINARY) = CAST(LOWER(?) AS BINARY)');
    expect(sql).toContain('campaign_id = ?');
    expect(sql).toContain('ad_group_id = ?');
    expect(params).toEqual(['A1F83G8C2ARO7P', 'pokémon cards', '2026-10-30', '2026-11-28', 'auto1', 'ag1']);
  });

  it('names the manual campaign a moved term went to', async () => {
    answer({ clicks: 16, spend: 1.7, sales: 12, orders: 1 }, [{ campaign_name: 'Manual KW', entity_type: 'keyword' }]);
    const e = (await changeEffectService.effectsFor('esf_db_x', 'A1F83G8C2ARO7P', [row({ id: 2 })])).get(2)!;
    expect(e.moved_to).toEqual({ campaign_name: 'Manual KW', as: 'keyword' });
  });

  it('covers blocked ASINs, and says when a row has no campaign (whole account)', async () => {
    answer({ clicks: 3, spend: 0.9, sales: 0, orders: 0 }, []);
    const e = (await changeEffectService.effectsFor('esf_db_x', 'A1F83G8C2ARO7P', [
      row({ id: 3, entity_type: 'negative_target', entity_label: 'B0ABCDEF12', campaign_id: null, ad_group_id: null }),
    ])).get(3)!;
    expect(e.kind).toBe('blocked');
    expect(e.scope).toBe('account');
    const [sql] = query.mock.calls.find(([q]) => String(q).includes('sp_search_term_report'))!;
    expect(sql).not.toContain('campaign_id = ?');
  });
});
