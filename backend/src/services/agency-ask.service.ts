/**
 * "Ask about all my clients" (Aakaar list #95): one question about the agency's clients, answered
 * from the All Clients overview. Read only, no tools: the model gets the finished figures
 * (utils/agency-ask.util.ts) and writes the answer. Nothing is stored.
 */
import { aiProvider } from '../lib/ai-provider.js';
import { getExchangeRates } from '../lib/exchange-rate.client.js';
import { askContext, agencyAskSystemPrompt, ASK_MAX_QUESTION_CHARS } from '../utils/agency-ask.util.js';
import { noEmDash } from '../utils/plain-text.util.js';
import { logger } from '../utils/logger.js';
import { agencyOverviewService } from './agency-overview.service.js';
import { USD_EXCHANGE_RATES } from './agency-broadcast.service.js';

export type AgencyAskAnswer = { answer: string; period: string } | { pending: true };

export const agencyAskService = {
  async ask(agencyId: string, question: string, days: number): Promise<AgencyAskAnswer> {
    const q = question.trim().slice(0, ASK_MAX_QUESTION_CHARS);
    if (!q) throw new Error('Type a question.');
    if (!aiProvider.isEnabled()) throw new Error('Asking needs a Claude key on the server.');
    // Throws "Forbidden..." for an account that is not an agency.
    const o = await agencyOverviewService.overview(agencyId, days);
    if ('pending' in o) return { pending: true };
    const rates = await getExchangeRates(USD_EXCHANGE_RATES).catch(() => ({} as Record<string, number>));
    const ctx = askContext(o, rates);
    const t0 = Date.now();
    const r = await aiProvider.complete(
      [{ role: 'user', content: `Question: ${q}\n\nData (JSON):\n${JSON.stringify(ctx)}` }],
      { systemPrompt: agencyAskSystemPrompt(), maxTokens: 1200, effort: 'low' },
    );
    logger.info(`agency-ask: agency=${agencyId} clients=${ctx.clients_listed} in=${r.usage?.inputTokens ?? '?'} out=${r.usage?.outputTokens ?? '?'} ms=${Date.now() - t0}`);
    return { answer: noEmDash(r.content.trim()), period: ctx.period };
  },
};
