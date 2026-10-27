/**
 * ai-provider.test.ts
 *
 * The provider now calls Claude through the official SDK (mocked here). Pinned behaviour:
 *
 *   - no CLAUDE_API_KEY -> disabled, and `complete()` fails loudly rather than returning ''
 *   - 200     -> mapped to { content, model, usage } from text blocks and Claude's usage
 *   - refusal -> an error, not an empty success
 *   - jsonSchema -> output_config.format; temperature is never sent (400 on Sonnet 5.5)
 *   - B Mate's OpenAI-shaped chat -> Claude system / tool_use / tool_result blocks
 *   - forceTool -> never a forced tool_choice (400 on Sonnet 5.5), the tool list narrowed
 *
 * The provider is a module-level singleton that reads env in its CONSTRUCTOR, so every
 * test sets env first and then imports a fresh copy via resetModules().
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AiMessage } from '../../types/advertising.types.js';

const create = vi.fn();
vi.mock('@anthropic-ai/sdk', () => ({
  default: class { messages = { create }; },
}));

const MESSAGES: AiMessage[] = [{ role: 'user', content: 'hello' }];

async function loadProvider(env: Record<string, string | undefined>) {
  vi.resetModules();
  for (const [k, v] of Object.entries(env)) vi.stubEnv(k, v ?? '');
  return (await import('../../lib/ai-provider.js')).aiProvider;
}

const reply = (over: Record<string, unknown> = {}) => ({
  model: 'claude-sonnet-5-5',
  stop_reason: 'end_turn',
  content: [{ type: 'thinking', thinking: '' }, { type: 'text', text: '{"ok":true}' }],
  usage: { input_tokens: 100, cache_read_input_tokens: 20, cache_creation_input_tokens: 0, output_tokens: 45 },
  ...over,
});

beforeEach(() => { create.mockReset(); });

describe('ai-provider, configuration', () => {
  it('is disabled without CLAUDE_API_KEY and refuses to complete', async () => {
    const p = await loadProvider({ CLAUDE_API_KEY: undefined });
    expect(p.isEnabled()).toBe(false);
    await expect(p.complete(MESSAGES)).rejects.toThrow(/CLAUDE_API_KEY/);
  });

  it('uses Claude Sonnet 5.5 unless CLAUDE_MODEL says otherwise', async () => {
    create.mockResolvedValue(reply());
    let p = await loadProvider({ CLAUDE_API_KEY: 'k', CLAUDE_MODEL: undefined });
    await p.complete(MESSAGES);
    expect(create.mock.calls[0]![0].model).toBe('claude-sonnet-5-5');
    p = await loadProvider({ CLAUDE_API_KEY: 'k', CLAUDE_MODEL: 'claude-opus-5-5' });
    await p.complete(MESSAGES);
    expect(create.mock.calls[1]![0].model).toBe('claude-opus-5-5');
  });
});

describe('ai-provider, complete', () => {
  it('maps text blocks and usage (cache reads counted as input)', async () => {
    create.mockResolvedValue(reply());
    const p = await loadProvider({ CLAUDE_API_KEY: 'k' });
    const r = await p.complete(MESSAGES, { systemPrompt: 'be brief' });
    expect(r.content).toBe('{"ok":true}');
    expect(r.usage).toEqual({ inputTokens: 120, outputTokens: 45 });
    const body = create.mock.calls[0]![0];
    expect(body.system).toBe('be brief');
    expect(body.messages).toEqual([{ role: 'user', content: 'hello' }]);
  });

  it('sends jsonSchema as output_config.format and never a temperature', async () => {
    create.mockResolvedValue(reply());
    const p = await loadProvider({ CLAUDE_API_KEY: 'k' });
    await p.complete(MESSAGES, { temperature: 0, jsonSchema: { name: 'plan', schema: { type: 'object' } } });
    const body = create.mock.calls[0]![0];
    expect(body.output_config.format).toEqual({ type: 'json_schema', schema: { type: 'object' } });
    expect(body.temperature).toBeUndefined();
  });

  it('treats a refusal as an error, not an empty success', async () => {
    create.mockResolvedValue(reply({ stop_reason: 'refusal', content: [], stop_details: { category: 'cyber' } }));
    const p = await loadProvider({ CLAUDE_API_KEY: 'k' });
    await expect(p.complete(MESSAGES)).rejects.toThrow(/declined.*cyber/);
  });

  it('completeJson parses a fenced json block', async () => {
    create.mockResolvedValue(reply({ content: [{ type: 'text', text: '```json\n{"a":1}\n```' }] }));
    const p = await loadProvider({ CLAUDE_API_KEY: 'k' });
    expect(await p.completeJson<{ a: number }>(MESSAGES)).toEqual({ a: 1 });
  });
});

describe('ai-provider, chatWithTools (B Mate)', () => {
  const tools = [
    { name: 'list_campaigns', description: 'List campaigns', parameters: { type: 'object', properties: {} } },
    { name: 'ask_admin', description: 'Ask a question', parameters: { type: 'object', properties: {} } },
  ];

  it('turns OpenAI-shaped history into Claude blocks and returns tool calls as JSON strings', async () => {
    create.mockResolvedValue(reply({
      stop_reason: 'tool_use',
      content: [{ type: 'text', text: 'Looking.' }, { type: 'tool_use', id: 'toolu_1', name: 'list_campaigns', input: { days: 30 } }],
    }));
    const p = await loadProvider({ CLAUDE_API_KEY: 'k' });
    const r = await p.chatWithTools([
      { role: 'system', content: 'You are B Mate.' },
      { role: 'user', content: 'show campaigns' },
      { role: 'assistant', content: null, tool_calls: [
        { id: 'call_a', type: 'function', function: { name: 'list_campaigns', arguments: '{"days":7}' } },
        { id: 'call_b', type: 'function', function: { name: 'list_campaigns', arguments: '{"days":30}' } },
      ] },
      { role: 'tool', tool_call_id: 'call_a', content: '{"rows":1}' },
      { role: 'tool', tool_call_id: 'call_b', content: '{"rows":2}' },
      { role: 'user', content: 'and more' },
    ], tools);

    const body = create.mock.calls[0]![0];
    expect(body.system).toBe('You are B Mate.');
    expect(body.messages).toEqual([
      { role: 'user', content: 'show campaigns' },
      { role: 'assistant', content: [
        { type: 'tool_use', id: 'call_a', name: 'list_campaigns', input: { days: 7 } },
        { type: 'tool_use', id: 'call_b', name: 'list_campaigns', input: { days: 30 } },
      ] },
      { role: 'user', content: [
        { type: 'tool_result', tool_use_id: 'call_a', content: '{"rows":1}' },
        { type: 'tool_result', tool_use_id: 'call_b', content: '{"rows":2}' },
      ] },
      { role: 'user', content: 'and more' },
    ]);
    expect(body.thinking).toEqual({ type: 'between_tools' });
    expect(body.temperature).toBeUndefined();
    expect(r.content).toBe('Looking.');
    expect(r.toolCalls).toEqual([{ id: 'toolu_1', name: 'list_campaigns', arguments: '{"days":30}' }]);
  });

  it('forceTool narrows the tools and asks in the prompt, never a forced tool_choice', async () => {
    create.mockResolvedValue(reply());
    const p = await loadProvider({ CLAUDE_API_KEY: 'k' });
    await p.chatWithTools([{ role: 'user', content: 'x' }], tools, { forceTool: 'ask_admin' });
    const body = create.mock.calls[0]![0];
    expect(body.tools.map((t: { name: string }) => t.name)).toEqual(['ask_admin']);
    expect(body.tool_choice).toEqual({ type: 'auto' });
    expect(body.system).toMatch(/calling the ask_admin tool/);
  });
});
