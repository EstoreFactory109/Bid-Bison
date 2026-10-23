/**
 * ai-provider.ts — the single outbound LLM hop for the whole backend.
 *
 * Provider: OpenAI Chat Completions.
 *
 * The public surface (`isEnabled` / `complete` / `completeJson`) is deliberately
 * unchanged from the previous Anthropic implementation so that every existing caller
 * — today only `services/ai-optimization.service.ts` — keeps working untouched.
 *
 * Two things callers should know:
 *
 *  1. `complete()` returns `usage`. `completeJson()` does NOT — it throws the token
 *     counts away. Anything that records cost per call (Autopilot does) must use
 *     `complete()` and parse the content itself.
 *  2. `opts.jsonSchema` turns on OpenAI's enforced structured output. That guarantees
 *     the SHAPE of the reply and nothing else — it says nothing about whether the ids
 *     inside are real or the numbers sane. Domain validation is still the caller's job.
 */

import { logger } from '../utils/logger.js';
import type { AiMessage, AiCompletionOptions, AiCompletionResult } from '../types/advertising.types.js';

const OPENAI_API_URL = 'https://api.openai.com/v1/chat/completions';

/**
 * Overridable with OPENAI_MODEL. This constant is a known-valid id, not a
 * recommendation — confirm the current best price/capability model for this workload
 * before production rather than inheriting whatever was cheapest when this was written.
 */
const DEFAULT_MODEL      = 'gpt-4o-mini';
const DEFAULT_MAX_TOKENS = 2048;
const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_RETRIES        = 2;

interface OpenAiErrorBody {
  error?: { message?: string; type?: string; code?: string };
}

interface OpenAiResponseBody {
  id:      string;
  model:   string;
  choices: Array<{
    index:         number;
    message:       { role: string; content: string | null; refusal?: string | null };
    finish_reason: string;
  }>;
  usage?: { prompt_tokens: number; completion_tokens: number; total_tokens: number };
}

/**
 * An error the retry loop must not swallow.
 *
 * The previous implementation threw a plain Error for a non-retryable 4xx and was then
 * caught by its own `catch`, which fell through to the next iteration — so every
 * "do not retry" case retried the full budget anyway, tripling the damage of a bad
 * request instead of failing fast. Tagging the class is what makes the catch able to
 * tell "this attempt failed" from "stop attempting".
 */
class NonRetryableAiError extends Error {
  readonly nonRetryable = true;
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
    this.apiKey  = process.env['OPENAI_API_KEY'] ?? '';
    this.model   = process.env['OPENAI_MODEL'] ?? DEFAULT_MODEL;
    this.enabled = this.apiKey.length > 0;

    if (!this.enabled) {
      logger.warn('ai-provider: OPENAI_API_KEY not set, AI completions disabled, falling back to rule-based analysis');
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
      throw new Error('AI provider is not configured. Set OPENAI_API_KEY to enable AI features.');
    }

    const start = Date.now();
    let lastError: Error = new Error('Unknown error');

    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (attempt > 0) {
        await sleep(500 * attempt);
      }

      try {
        // OpenAI carries the system prompt as the first message rather than a
        // top-level field, so it is prepended here instead of set alongside.
        const chatMessages: Array<{ role: string; content: string }> = [];
        if (opts.systemPrompt) {
          chatMessages.push({ role: 'system', content: opts.systemPrompt });
        }
        for (const m of messages) {
          chatMessages.push({ role: m.role, content: m.content });
        }

        const body: Record<string, unknown> = {
          model:      this.model,
          max_completion_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
          messages:   chatMessages,
        };

        if (opts.temperature !== undefined) {
          body['temperature'] = opts.temperature;
        }

        if (opts.jsonSchema) {
          body['response_format'] = {
            type: 'json_schema',
            json_schema: {
              name:   opts.jsonSchema.name,
              schema: opts.jsonSchema.schema,
              strict: true,
            },
          };
        }

        const response = await withTimeout(
          fetch(OPENAI_API_URL, {
            method:  'POST',
            headers: {
              'content-type':  'application/json',
              'authorization': `Bearer ${this.apiKey}`,
            },
            body: JSON.stringify(body),
          }),
          DEFAULT_TIMEOUT_MS,
        );

        if (!response.ok) {
          const errBody = (await response.json().catch(() => ({}))) as OpenAiErrorBody;
          const msg = errBody.error?.message ?? `HTTP ${response.status}`;
          // 5xx and rate limits are worth another attempt; a 4xx is our own bug and is not.
          if (response.status >= 500 || response.status === 429) {
            lastError = new Error(`OpenAI API error: ${msg}`);
            continue;
          }
          throw new NonRetryableAiError(`OpenAI API error: ${msg}`);
        }

        const data = (await response.json()) as OpenAiResponseBody;
        const choice = data.choices?.[0];

        // A refusal is a successful HTTP call that deliberately carries no answer.
        // Surfacing it as an error routes the caller to its fallback instead of
        // letting an empty string look like a valid empty result.
        // Non-retryable: a model that declines this prompt declines it again. The
        // caller's rule-based fallback is the right next step, not three more calls.
        if (choice?.message?.refusal) {
          throw new NonRetryableAiError(`OpenAI refused the request: ${choice.message.refusal}`);
        }

        return {
          content:   choice?.message?.content ?? '',
          model:     data.model,
          usage: {
            inputTokens:  data.usage?.prompt_tokens     ?? 0,
            outputTokens: data.usage?.completion_tokens ?? 0,
          },
          durationMs: Date.now() - start,
        };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (err instanceof NonRetryableAiError) {
          logger.error(`ai-provider: non-retryable failure - ${lastError.message}`);
          throw lastError;
        }
        if (attempt < MAX_RETRIES) {
          logger.warn(`ai-provider: attempt ${attempt + 1} failed - ${lastError.message}`);
        }
      }
    }

    logger.error('ai-provider: all retries exhausted', { error: lastError.message });
    throw lastError;
  }

  /**
   * One chat turn with tools (OpenAI function calling), for B Mate.
   *
   * Takes raw chat messages, including earlier assistant tool calls and `tool` results,
   * because a tool conversation cannot be squeezed into the plain {role, content} shape the
   * other methods use. Returns the assistant message: text, tool calls, or both.
   */
  async chatWithTools(
    messages: Array<Record<string, unknown>>,
    tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>,
    opts: { maxTokens?: number; temperature?: number; timeoutMs?: number; /** Force this one tool. */ forceTool?: string; /** Force at least one tool call (any tool). */ requireTool?: boolean } = {},
  ): Promise<{
    content: string;
    toolCalls: Array<{ id: string; name: string; arguments: string }>;
    model: string;
    usage: { inputTokens: number; outputTokens: number };
  }> {
    if (!this.enabled) {
      throw new Error('AI provider is not configured. Set OPENAI_API_KEY to enable AI features.');
    }
    let lastError: Error = new Error('Unknown error');
    for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
      if (attempt > 0) await sleep(500 * attempt);
      try {
        const body: Record<string, unknown> = {
          model: this.model,
          max_completion_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
          messages,
          ...(tools.length ? { tools: tools.map((t) => ({ type: 'function', function: t })), tool_choice: opts.forceTool ? { type: 'function', function: { name: opts.forceTool } } : opts.requireTool ? 'required' : 'auto' } : {}),
          ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
        };
        const response = await withTimeout(
          fetch(OPENAI_API_URL, {
            method: 'POST',
            headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
            body: JSON.stringify(body),
          }),
          opts.timeoutMs ?? 60_000,
        );
        if (!response.ok) {
          const errBody = (await response.json().catch(() => ({}))) as OpenAiErrorBody;
          const msg = errBody.error?.message ?? `HTTP ${response.status}`;
          if (response.status >= 500 || response.status === 429) { lastError = new Error(`OpenAI API error: ${msg}`); continue; }
          throw new NonRetryableAiError(`OpenAI API error: ${msg}`);
        }
        const data = (await response.json()) as {
          model: string;
          choices: Array<{ message: { content: string | null; refusal?: string | null; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> } }>;
          usage?: { prompt_tokens: number; completion_tokens: number };
        };
        const msg = data.choices?.[0]?.message;
        if (msg?.refusal) throw new NonRetryableAiError(`OpenAI refused the request: ${msg.refusal}`);
        return {
          content: msg?.content ?? '',
          toolCalls: (msg?.tool_calls ?? []).map((c) => ({ id: c.id, name: c.function.name, arguments: c.function.arguments })),
          model: data.model,
          usage: { inputTokens: data.usage?.prompt_tokens ?? 0, outputTokens: data.usage?.completion_tokens ?? 0 },
        };
      } catch (err) {
        lastError = err instanceof Error ? err : new Error(String(err));
        if (err instanceof NonRetryableAiError) throw lastError;
      }
    }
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
