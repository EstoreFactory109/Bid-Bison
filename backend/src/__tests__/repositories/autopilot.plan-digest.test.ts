/**
 * Tests for the per-feature digest the plan list derives from `validated_plan`.
 *
 * It exists so the Plans screen can say what each plan did to each feature without the plan
 * blobs crossing the wire — a 50-row page carrying three mediumtext columns each is megabytes
 * for a table of counts.
 *
 * Two things have burned here before and are pinned down:
 *
 *  1. JSON_EXTRACT returns the LITERALS true/false, which arrive from mysql2 as the strings
 *     "true"/"false". `Boolean("false")` is true, so a plan with harvesting switched off
 *     would have displayed as switched on.
 *  2. `validated_plan` holds a model's reply. A truncated write makes JSON_LENGTH raise, and
 *     an unguarded read turns one bad row into an empty screen for the whole account.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const query = vi.fn();

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn(() => ({ query })) }));

const { autopilotRepository } = await import('../../repositories/autopilot.repository.js');

const DB = 'esf_db_test';

beforeEach(() => {
  vi.clearAllMocks();
});

/** mysql2 hands back [rows, fields]; only rows are read. */
const rows = (r: unknown[]) => [r, []];

describe('listPlans — the derived digest', () => {
  it('reads booleans that arrive as the strings "true" and "false"', async () => {
    query
      .mockResolvedValueOnce(rows([{ total: 1 }]))
      .mockResolvedValueOnce(rows([{
        id: 1, marketplace_id: 'ATVPDKIKX0DER', status: 'applied',
        assignment_count: 84, summary: 'Scaled 12 winners',
        harvest_enabled: 'true', harvest_min_clicks: 10, harvest_acos_multiple: 1,
        harvest_campaigns: 31,
        negation_enabled: 'false', negation_min_clicks: 15, negation_match_type: 'NEGATIVE_EXACT',
      }]));

    const { rows: out } = await autopilotRepository.listPlans(DB, {}, 20, 0);

    expect(out[0]).toMatchObject({
      assignment_count: 84,
      harvest_enabled: true,
      // The one that matters: Boolean('false') is true, so a naive cast reported harvesting
      // as on for every plan that had switched it off.
      negation_enabled: false,
      harvest_campaigns: 31,
      negation_match_type: 'NEGATIVE_EXACT',
    });
  });

  it('reports a plan with no validated_plan as unknown, not as zero', async () => {
    // A plan that failed before validating genuinely has no assignments recorded. Showing
    // "0 campaigns" would read as "it looked and found nothing", which is a different and
    // much less alarming thing than "it never produced a plan".
    query
      .mockResolvedValueOnce(rows([{ total: 1 }]))
      .mockResolvedValueOnce(rows([{
        id: 2, marketplace_id: 'ATVPDKIKX0DER', status: 'failed',
        assignment_count: null, summary: null,
        harvest_enabled: null, negation_enabled: null,
      }]));

    const { rows: out } = await autopilotRepository.listPlans(DB, {}, 20, 0);

    expect(out[0]!.assignment_count).toBeNull();
    expect(out[0]!.harvest_enabled).toBeNull();
    expect(out[0]!.summary).toBeNull();
  });

  it('leaves the digest off reads that do not derive it', async () => {
    // getPlanById selects the blobs themselves and has no digest columns. Returning zeros
    // there would have the detail view contradict the list it was opened from.
    query.mockResolvedValueOnce(rows([{
      id: 3, marketplace_id: 'ATVPDKIKX0DER', status: 'applied', validated_plan: '{}',
    }]));

    const plan = await autopilotRepository.getPlanById(DB, 3);

    expect(plan).not.toBeNull();
    expect('assignment_count' in (plan as object)).toBe(false);
  });

  it('guards every JSON read, so one malformed plan cannot empty the page', async () => {
    query
      .mockResolvedValueOnce(rows([{ total: 0 }]))
      .mockResolvedValueOnce(rows([]));

    await autopilotRepository.listPlans(DB, {}, 20, 0);

    const sql = String(query.mock.calls[1]?.[0] ?? '');
    // Every extraction goes through the same guarded expression; none reads the raw column.
    expect(sql).toContain('JSON_VALID(validated_plan)');
    expect(sql).not.toMatch(/JSON_LENGTH\(validated_plan/);
    expect(sql).not.toMatch(/JSON_EXTRACT\(validated_plan/);
  });

  it('still keeps the blobs out of the list', async () => {
    query
      .mockResolvedValueOnce(rows([{ total: 0 }]))
      .mockResolvedValueOnce(rows([]));

    await autopilotRepository.listPlans(DB, {}, 20, 0);

    const sql = String(query.mock.calls[1]?.[0] ?? '').replace(/\s+/g, ' ');
    const selectList = sql.slice(0, sql.indexOf('FROM autopilot_plans'));
    // Named in a guard expression, never selected as a column of its own.
    expect(selectList).not.toMatch(/,\s*validated_plan\b/);
    expect(selectList).not.toContain('snapshot');
    expect(selectList).not.toContain('raw_plan');
  });
});
