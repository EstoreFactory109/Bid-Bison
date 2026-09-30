/**
 * ai-provider.test.ts
 *
 * The provider had ZERO tests while it was the Anthropic implementation, which is how
 * it kept a `completeJson()` that silently discards token usage and a fence-stripper
 * nobody had ever exercised. The swap to OpenAI is the moment to pin the behaviour
 * every caller depends on:
 *
 *   - no key  → disabled, and `complete()` fails loudly rather than returning ''
 *   - 200     → response mapped to { content, model, usage } with OpenAI's field names
 *   - 429/5xx → retried
 *   - 4xx     → NOT retried (it is our bug; retrying just burns the rate limit)
 *   - refusal → an error, not an empty success
 *
 * The provider is a module-level singleton that reads env in its CONSTRUCTOR, so every
 * test sets env first and then dynamically imports a fresh copy via resetModules().
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { AiMessage } from '../../types/advertising.types.js';

const MESSAGES: AiMessage[] = [{ role: 'user', content: 'hello' }];

/** Fresh module instance with the given env, since the key is captured at construction. */
async function loadProvider(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) vi.stubEnv(k, '');
    else vi.stubEnv(k, v);
  }
  const mod = await import('../../lib/ai-provider.js');
  return mod.aiProvider;
}

function okResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

function errResponse(status: number, message: string) {
  return { ok: false, status, json: async () => ({ error: { message } }) };
}

const SUCCESS_BODY = {
  id: 'chatcmpl-1',
  model: 'gpt-4o-mini-2024-07-18',
  choices: [{ index: 0, message: { role: 'assistant', content: '{"ok":true}' }, finish_reason: 'stop' }],
  usage: { prompt_tokens: 120, completion_tokens: 45, total_tokens: 165 },
};

beforeEach(() => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('ai-provider — disabled state', () => {
  it('is disabled when OPENAI_API_KEY is absent', async () => {
    const provider = await loadProvider({ OPENAI_API_KEY: undefined });
    expect(provider.isEnabled()).toBe(false);
  });

  it('throws a configuration error rather than returning an empty completion', async () => {
    const provider = await loadProvider({ OPENAI_API_KEY: undefined });
    await expect(provider.complete(MESSAGES)).rejects.toThrow(/OPENAI_API_KEY/);
  });

  it('is enabled as soon as a key is present', async () => {
    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    expect(provider.isEnabled()).toBe(true);
  });
});

describe('ai-provider — response mapping', () => {
  it('maps prompt_tokens/completion_tokens onto inputTokens/outputTokens', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(SUCCESS_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    const result = await provider.complete(MESSAGES);

    expect(result.content).toBe('{"ok":true}');
    expect(result.model).toBe('gpt-4o-mini-2024-07-18');
    expect(result.usage).toEqual({ inputTokens: 120, outputTokens: 45 });
    expect(result.durationMs).toBeGreaterThanOrEqual(0);
  });

  it('sends the system prompt as the first message, not a top-level field', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(SUCCESS_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    await provider.complete(MESSAGES, { systemPrompt: 'be terse' });

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.messages[0]).toEqual({ role: 'system', content: 'be terse' });
    expect(body.messages[1]).toEqual({ role: 'user', content: 'hello' });
    expect(body.system).toBeUndefined();
  });

  it('honours OPENAI_MODEL over the built-in default', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(SUCCESS_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test', OPENAI_MODEL: 'some-other-model' });
    await provider.complete(MESSAGES);

    const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(body.model).toBe('some-other-model');
  });

  it('sends a strict json_schema response_format only when jsonSchema is passed', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse(SUCCESS_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });

    await provider.complete(MESSAGES);
    const withoutSchema = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    expect(withoutSchema.response_format).toBeUndefined();

    await provider.complete(MESSAGES, {
      jsonSchema: { name: 'plan', schema: { type: 'object', properties: {} } },
    });
    const withSchema = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(withSchema.response_format.type).toBe('json_schema');
    expect(withSchema.response_format.json_schema.name).toBe('plan');
    expect(withSchema.response_format.json_schema.strict).toBe(true);
  });

  it('treats a refusal as an error, not as an empty success, and does not retry it', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({
      ...SUCCESS_BODY,
      choices: [{ index: 0, message: { role: 'assistant', content: null, refusal: 'cannot help' }, finish_reason: 'stop' }],
    }));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    await expect(provider.complete(MESSAGES)).rejects.toThrow(/refused/i);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('ai-provider — retry policy', () => {
  it('retries a 429 and succeeds on the follow-up attempt', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(errResponse(429, 'rate limited'))
      .mockResolvedValueOnce(okResponse(SUCCESS_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    const result = await provider.complete(MESSAGES);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.content).toBe('{"ok":true}');
  });

  it('retries a 500 and succeeds on the follow-up attempt', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(errResponse(500, 'server error'))
      .mockResolvedValueOnce(okResponse(SUCCESS_BODY));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    const result = await provider.complete(MESSAGES);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.usage?.inputTokens).toBe(120);
  });

  it('does NOT retry a 400 — a bad request is our bug, and retrying only burns quota', async () => {
    const fetchMock = vi.fn().mockResolvedValue(errResponse(400, 'invalid schema'));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    await expect(provider.complete(MESSAGES)).rejects.toThrow(/invalid schema/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('gives up after the retry budget and surfaces the last error', async () => {
    const fetchMock = vi.fn().mockResolvedValue(errResponse(503, 'unavailable'));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    await expect(provider.complete(MESSAGES)).rejects.toThrow(/unavailable/);
    expect(fetchMock).toHaveBeenCalledTimes(3); // initial + MAX_RETRIES
  });
});

describe('ai-provider — completeJson', () => {
  it('parses a fenced ```json block', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({
      ...SUCCESS_BODY,
      choices: [{ index: 0, message: { role: 'assistant', content: '```json\n{"a":1}\n```' }, finish_reason: 'stop' }],
    }));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    await expect(provider.completeJson<{ a: number }>(MESSAGES)).resolves.toEqual({ a: 1 });
  });

  it('throws a diagnosable error when the reply is not JSON at all', async () => {
    const fetchMock = vi.fn().mockResolvedValue(okResponse({
      ...SUCCESS_BODY,
      choices: [{ index: 0, message: { role: 'assistant', content: 'I think you should raise bids.' }, finish_reason: 'stop' }],
    }));
    vi.stubGlobal('fetch', fetchMock);

    const provider = await loadProvider({ OPENAI_API_KEY: 'sk-test' });
    await expect(provider.completeJson(MESSAGES)).rejects.toThrow(/not valid JSON/);
  });
});
