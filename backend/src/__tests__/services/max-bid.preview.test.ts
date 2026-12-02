/**
 * The bids above max bids typed in the dialog, before they are saved (Basecamp, That Mouse:
 * "a user needs to see those bids before and after setting the cap"). Nothing is saved.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(async () => ({ id: 593, db_name: 'esf_db_test' })) },
}));
vi.mock('../../repositories/max-bid.repository.js', () => ({
  maxBidRepository: { overMax: vi.fn(), save: vi.fn(), saveExtraLimits: vi.fn() },
}));

const { maxBidRepository } = await import('../../repositories/max-bid.repository.js');
const { maxBidService, MaxBidInputError } = await import('../../services/max-bid.service.js');

const UK = 'A1F83G8C2ARO7P';
const row = (id: string, bid: number) => ({ keyword_id: id, keyword: id, match_type: 'EXACT', ad_type: 'SP', bid, max_bid: 0.25 });

describe('maxBidService.preview', () => {
  beforeEach(() => vi.mocked(maxBidRepository.overMax).mockReset());

  it('lists the bids above the typed values and saves nothing', async () => {
    vi.mocked(maxBidRepository.overMax).mockResolvedValue([row('a', 0.48), row('b', 0.26)] as never);
    const out = await maxBidService.preview('593', UK, { SP: '0.25', SB: '', SD: undefined });
    expect(vi.mocked(maxBidRepository.overMax).mock.calls[0]![2]).toMatchObject({ SP: 0.25, SB: null, SD: null });
    expect(out.over_total).toBe(2);
    expect(out.over_by_type).toEqual({ SP: 2, SB: 0, SD: 0 });
    expect(out.currency).toBe('£');
    expect(maxBidRepository.save).not.toHaveBeenCalled();
  });

  it('reads nothing when no max is typed', async () => {
    const out = await maxBidService.preview('593', UK, {});
    expect(maxBidRepository.overMax).not.toHaveBeenCalled();
    expect(out.over_total).toBe(0);
  });

  it('refuses a max under Amazon\'s minimum bid, like saving does', async () => {
    await expect(maxBidService.preview('593', UK, { SP: '0.001' })).rejects.toBeInstanceOf(MaxBidInputError);
  });
});
