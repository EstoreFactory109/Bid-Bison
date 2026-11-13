/**
 * GET /advertising/dashboard/active-keywords: its only reader, the dashboard's active-keywords
 * modal, renders CTR as "{CTR}%". The query used to return a fraction, so 1.2% showed as
 * "0.01%". CTR is now a percent; ACoS stays a fraction (the modal shows it beside
 * ACoS_percentage).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));

import { getTenantPool } from '../../lib/tenant-db.js';
import { advertisingRepository } from '../../repositories/advertising.repository.js';

const query = vi.fn();

beforeEach(() => {
  query.mockResolvedValue([[], null]);
  vi.mocked(getTenantPool).mockReturnValue({ query } as never);
});

describe('advertisingRepository.getActiveKeywords', () => {
  it('returns CTR as a percent and keeps ACoS a fraction', async () => {
    await advertisingRepository.getActiveKeywords('esf_db_abcdef0123_ann', 'ATVPDKIKX0DER', '2026-10-01', '2026-10-31');
    const sql = String(query.mock.calls[0]![0]).replace(/\s+/g, ' ');

    expect(sql).toContain('ROUND(IFNULL((SUM(clicks)/NULLIF(SUM(impressions),0))*100,0),2) AS CTR');
    expect(sql).not.toContain('ROUND(IFNULL(SUM(clicks)/NULLIF(SUM(impressions),0),0),2) AS CTR');
    expect(sql).toMatch(/ROUND\(IFNULL\(SUM\(cost\)\/NULLIF\(SUM\(sales\d+d\),0\),0\),2\) AS ACoS,/);
  });
});
