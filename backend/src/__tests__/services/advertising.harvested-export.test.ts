/**
 * Tests for the "Download" on the Keyword Harvesting page.
 *
 * What the seller gets has to be right in four ways:
 *
 *  1. Both routes are in it — the automatic harvester and the seller's own clicks on the
 *     page — and each row says which.
 *  2. The negative file says what its Campaign column MEANS, because the two writers record
 *     different campaigns: the harvester logs where the term was found, a manual negate logs
 *     where the negative went.
 *  3. Shopper-typed search terms cannot run as spreadsheet formulas when the file is opened.
 *  4. An empty result is reported in words, not as a file with a header row and nothing else.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn() },
}));
vi.mock('../../repositories/advertising.repository.js', () => ({
  advertisingRepository: { listHarvestedForExport: vi.fn() },
}));

const { advertisingService } = await import('../../services/advertising.service.js');
const { advertisingRepository } = await import('../../repositories/advertising.repository.js');
const { userRepository } = await import('../../repositories/user.repository.js');

const repo = vi.mocked(advertisingRepository.listHarvestedForExport);

const row = (over: Record<string, unknown> = {}) => ({
  date: '2026-10-01', created_at: 0, remark: null, status: 'success',
  rule_name: 'Keyword harvesting (by Bid Bison AI)',
  campaign_id: 'c1', campaign_name: 'Jeep — SP', ad_group_id: 'ag1', ad_group_name: 'Tops',
  keyword_text: 'jeep soft top', match_type: 'EXACT', new_bid: 0.45, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(userRepository.findById).mockResolvedValue({ id: 1, db_name: 'esf_db_test' } as never);
});

describe('exportHarvestedKeywords', () => {
  it('returns null when there is nothing, so the page can say so', async () => {
    repo.mockResolvedValue([]);
    expect(await advertisingService.exportHarvestedKeywords('1', { marketplace_id: 'ATVPDKIKX0DER' })).toBeNull();
  });

  it('labels automatic and manual rows, and names the rule only for automatic ones', async () => {
    repo.mockResolvedValue([row(), row({ remark: 'manual', rule_name: null, keyword_text: 'roof rack' })] as never);
    const out = await advertisingService.exportHarvestedKeywords('1', { marketplace_id: 'ATVPDKIKX0DER' });
    const lines = out!.csv.split('\n');
    expect(lines[0]).toBe('Date,Source,Rule,Campaign,Ad group,Keyword,Match type,Bid ($),Status');
    expect(lines[1]).toContain('Automatic,Keyword harvesting (by Bid Bison AI)');
    expect(lines[2]).toMatch(/^2026-10-01,Manual,,/);
    expect(out!.filename).toMatch(/^bid-bison-harvested-keywords-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('says what the Campaign column means in the negative file', async () => {
    repo.mockResolvedValue([
      row({ match_type: 'NEGATIVE_EXACT' }),
      row({ remark: 'manual', match_type: 'NEGATIVE_PHRASE' }),
    ] as never);
    const out = await advertisingService.exportHarvestedKeywords('1', { marketplace_id: 'ATVPDKIKX0DER', kind: 'negative' });
    const lines = out!.csv.split('\n');
    expect(lines[0]).toContain('Campaign is,Search term');
    expect(lines[1]).toContain('Where the term was found');
    expect(lines[1]).toContain('Negative exact');
    expect(lines[2]).toContain('Where it was blocked');
    expect(repo).toHaveBeenCalledWith('esf_db_test', 'ATVPDKIKX0DER', 'negative', expect.any(String), expect.any(String));
  });

  it('marks a later-removed row rather than dropping it', async () => {
    repo.mockResolvedValue([row({ status: 'reverted' })] as never);
    const out = await advertisingService.exportHarvestedKeywords('1', { marketplace_id: 'ATVPDKIKX0DER' });
    expect(out!.csv).toContain('Removed later');
  });

  it('defuses a search term that would run as a spreadsheet formula', async () => {
    repo.mockResolvedValue([
      row({ keyword_text: '=HYPERLINK("http://evil","click")' }),
      row({ keyword_text: '+cmd' }),
      row({ keyword_text: '@sum' }),
    ] as never);
    const out = await advertisingService.exportHarvestedKeywords('1', { marketplace_id: 'ATVPDKIKX0DER' });
    const body = out!.csv.split('\n').slice(1).join('\n');
    expect(body).not.toMatch(/(^|,)"?=HYPERLINK/m);
    expect(body).toContain("'+cmd");
    expect(body).toContain("'@sum");
  });

  it('keeps the bid a number', async () => {
    repo.mockResolvedValue([row({ new_bid: 1.2 })] as never);
    const out = await advertisingService.exportHarvestedKeywords('1', { marketplace_id: 'ATVPDKIKX0DER' });
    expect(out!.csv.split('\n')[1]).toContain(',1.20,');
  });
});
