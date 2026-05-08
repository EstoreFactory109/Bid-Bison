import { logger } from '../utils/logger.js';
import type { AiMessage, AiCompletionOptions, AiCompletionResult } from '../types/advertising.types.js';

const ANTHROPIC_API_URL = 'https://api.anthropic.com/v1/messages';
const DEFAULT_MODEL      = 'claude-haiku-4-5-20251001';
const DEFAULT_MAX_TOKENS = 2048;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RETRIES        = 2;

interface AnthropicErrorBody {
  error?: { message?: string; type?: string };
}

interface AnthropicResponseBody {
  id:      string;
  model:   string;
  content: Array<{ type: string; text: string }>;
  usage:   { input_tokens: number; output_tokens: number };
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`AI provider timed out after ${ms}ms`)), ms),
    ),
  ]);
}

async function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class AiProvider {
  private readonly apiKey: string;
  private readonly model:  string;
  private readonly enabled: boolean;

  constructor() {
    this.apiKey  = process.env['ANTHROPIC_API_KEY'] ?? '';
    this.model   = process.env['AI_MODEL'] ?? DEFAULT_MODEL;
    this.enabled = this.apiKey.length > 0;

    if (!this.enabled) {
      logger.warn('ai-provider: ANTHROPIC_API_KEY not set — AI completions disabled, falling back to rule-based analysis');
    }
  }

  isEnabled(): boolean {
    return this.enabled;
  }

  async complete(
    messages: AiMessage[],
    opts: AiCompletionOptions = {},
  ): Promise<AiCompletionResult> {
    if (!this.enabled) {
      throw new Error('AI provider is not configured. Set ANTHROPIC_API_KEY to enable AI features.');
    }

    const start = Date.now();
    let lastError: Error = new Error('Unknown error');

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (attempt > 0) {
        await sleep(500 * attempt);
      }

      try {
        const body: Record<string, unknown> = {
          model:      this.model,
          max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
          messages,
        };

        if (opts.systemPrompt) {
          body['system'] = opts.systemPrompt;
        }

        if (opts.temperature !== undefined) {
          body['temperature'] = opts.temperature;
        }

        const response = await withTimeout(
          fetch(ANTHROPIC_API_URL, {
            method:  'POST',
            headers: {
              'content-type':       'application/json',
              'x-api-key':          this.apiKey,
              'anthropic-version':  '2023-06-01',
            },
            body: JSON.stringify(body),
          }),
          DEFAULT_TIMEOUT_MS,
        );

        if (!response.ok) {
          const errBody = (await response.json().catch(() => ({}))) as AnthropicErrorBody;
          const msg = errBody.error?.message ?? `HTTP ${response.status}`;
          if (response.status >= 500 || response.status === 429) {
            lastError = new Error(`Anthropic API error: ${msg}`);
            continue;
          }
          throw new Error(`Anthropic API error: ${msg}`);
        }

        const data = (await response.json()) as AnthropicResponseBody;
        const text = data.content.find((c) => c.type === 'text')?.text ?? '';

        return {
          content:   text,
          model:     data.model,
          usage: {
            inputTokens:  data.usage.input_tokens,
            outputTokens: data.usage.output_tokens,
          },
          durationMs: Date.now() - start,
        };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (attempt < MAX_RETRIES) {
          logger.warn(`ai-provider: attempt ${attempt + 1} failed — ${lastError.message}`);
        }
      }
    }

    logger.error('ai-provider: all retries exhausted', { error: lastError.message });
    throw lastError;
  }

  async completeJson<T>(
    messages: AiMessage[],
    opts: AiCompletionOptions = {},
  ): Promise<T> {
    const systemPrompt = [
      opts.systemPrompt ?? '',
      'You MUST respond with valid JSON only. No markdown, no explanation outside the JSON object.',
    ].filter(Boolean).join('\n\n');

    const result = await this.complete(messages, { ...opts, systemPrompt });

    const jsonStr = result.content
      .replace(/^```json\s*/i, '')
      .replace(/^```\s*/i, '')
      .replace(/```\s*$/i, '')
      .trim();

    try {
      return JSON.parse(jsonStr) as T;
    } catch {
      throw new Error(`AI response was not valid JSON: ${result.content.slice(0, 200)}`);
    }
  }
}

export const aiProvider = new AiProvider();
