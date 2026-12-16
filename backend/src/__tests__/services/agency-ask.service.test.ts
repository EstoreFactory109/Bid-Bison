import { beforeEach, describe, expect, it, vi } from 'vitest';

const overview = vi.fn();
const complete = vi.fn();
vi.mock('../../services/agency-overview.service.js', () => ({ agencyOverviewService: { overview: (...a: unknown[]) => overview(...a) } }));
vi.mock('../../lib/ai-provider.js', () => ({ aiProvider: { isEnabled: () => true, complete: (...a: unknown[]) => complete(...a) } }));
vi.mock('../../lib/exchange-rate.client.js', () => ({ getExchangeRates: vi.fn(async () => ({ GBP: 0.8 })) }));
vi.mock('../../services/agency-broadcast.service.js', () => ({ USD_EXCHANGE_RATES: 'x' }));

const { agencyAskService } = await import('../../services/agency-ask.service.js');

const ov = { period: { from: 'a', to: 'b' }, prior_period: { from: 'c', to: 'd' }, totals_usd: { now: {}, prior: {} }, clients_total: 0, clients_needing_attention: 0, clients: [] };

beforeEach(() => { overview.mockReset(); complete.mockReset(); });

describe('agencyAskService.ask', () => {
  it('answers from the overview and removes em dashes', async () => {
    overview.mockResolvedValue(ov);
    complete.mockResolvedValue({ content: 'Beta \u2014 ACoS 80%', usage: { inputTokens: 1, outputTokens: 1 } });
    const r = await agencyAskService.ask('9', '  Which client is worst?  ', 30);
    expect(r).toEqual({ answer: 'Beta - ACoS 80%', period: 'a to b' });
    expect(overview).toHaveBeenCalledWith('9', 30);
    const prompt = (complete.mock.calls[0]![0] as Array<{ content: string }>)[0]!.content;
    expect(prompt).toContain('Question: Which client is worst?');
  });

  it('passes "still building" straight on without calling the model', async () => {
    overview.mockResolvedValue({ pending: true });
    expect(await agencyAskService.ask('9', 'hi', 30)).toEqual({ pending: true });
    expect(complete).not.toHaveBeenCalled();
  });

  it('refuses an empty question, and lets the overview refuse a non-agency', async () => {
    await expect(agencyAskService.ask('9', '   ', 30)).rejects.toThrow('Type a question.');
    overview.mockRejectedValue(new Error('Forbidden: not an agency'));
    await expect(agencyAskService.ask('9', 'q', 30)).rejects.toThrow(/Forbidden/);
  });
});
