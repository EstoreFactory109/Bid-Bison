import { describe, it, expect } from 'vitest';
import { deletableSql, LISTING_KEEP_DAYS } from '../../services/listing-retention.service.js';

describe('listing retention: which rows may go', () => {
  it('never deletes a kept row, a recent row or a row without a snapshot id', () => {
    const sql = deletableSql([]);
    expect(sql).toContain('k.id IS NULL');
    expect(sql).toContain('p.created_at < ?');
    expect(sql).toContain('p.system_event_process_id IS NOT NULL');
    expect(sql).not.toContain('NOT IN');
  });

  it('leaves the newest snapshot of every marketplace alone', () => {
    expect(deletableSql([43804, 901])).toContain('p.system_event_process_id NOT IN (43804,901)');
  });

  it('drops anything that is not a whole number (no SQL from bad input)', () => {
    expect(deletableSql([12, Number.NaN, 1.5, 7] as number[])).toContain('NOT IN (12,7)');
  });

  it('keeps at least the 7-day price window with room', () => {
    expect(LISTING_KEEP_DAYS).toBeGreaterThanOrEqual(10);
  });
});
