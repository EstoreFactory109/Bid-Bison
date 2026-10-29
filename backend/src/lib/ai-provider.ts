/**
 * ai-provider.ts — the single outbound LLM hop for the whole backend.
 *
 * Provider: Anthropic Claude (Messages API, official SDK). Key from CLAUDE_API_KEY; model
 * Claude Sonnet 5.5 unless CLAUDE_MODEL names another.
 *
 * The public surface (`isEnabled` / `complete` / `completeJson` / `chatWithTools`) is the one
 * the OpenAI implementation had, so callers did not change. In particular `chatWithTools`
 * still takes and returns OpenAI-shaped chat messages (`tool_calls`, `role: 'tool'`): B Mate
 * stores its history that way, and the conversion to Claude's content blocks happens here.
 *
 * Things callers should know:
 *
 *  1. `complete()` returns `usage`. `completeJson()` does NOT — it throws the token counts
 *     away. Anything that records cost per call (Autopilot does) must use `complete()`.
 *  2. `opts.jsonSchema` turns on Claude's structured output (`output_config.format`). That
 *     guarantees the SHAPE of the reply and nothing else: whether the ids inside are real or
 *     the numbers sane is still the caller's job.
 *  3. `opts.temperature` is accepted and ignored: Claude Sonnet 5.5 rejects sampling
 *     parameters (400).
 *  4. Claude Sonnet 5.5 rejects forced tool choice (`any` / `tool`, a 400). `forceTool` and
 *     `requireTool` therefore narrow the tools and say so in the system prompt, with
 *     `tool_choice: auto`. A call is likely, not guaranteed; callers already check.
 */

import Anthropic from '@anthropic-ai/sdk';
import { logger } from '../utils/logger.js';
import type { AiMessage, AiCompletionOptions, AiCompletionResult } from '../types/advertising.types.js';

/** Claude Sonnet 5.5. Overridable with CLAUDE_MODEL. */
const DEFAULT_MODEL      = 'claude-sonnet-5-5';
const DEFAULT_MAX_TOKENS = 2048;
/**
 * Thinking counts toward max_tokens. Callers size maxTokens for the ANSWER (the OpenAI
 * habit), so this much is added on top to keep a reply from being cut off mid-JSON. Only
 * tokens actually generated are billed.
 */
const THINKING_HEADROOM  = 4000;
const DEFAULT_TIMEOUT_MS = 60_000;
/** The SDK retries 408/409/429/5xx and connection errors itself. */
const MAX_RETRIES        = 2;

type Effort = 'low' | 'medium' | 'high';

/** An OpenAI-shaped chat message, as B Mate builds and stores them. */
type ChatMessage = Record<string, unknown>;

/**
 * OpenAI-shaped chat messages to Claude's `system` + `messages`.
 *
 * system messages -> the top-level system prompt; an assistant `tool_calls` entry -> a
 * `tool_use` block; each `role: 'tool'` message -> a `tool_result` block, with consecutive
 * results merged into ONE user message (Claude reads a turn's parallel results together).
 * Empty assistant turns are dropped (Claude refuses empty content). Exported for the tests.
 */
export function toClaudeMessages(chat: ChatMessage[]): { system: string; messages: Anthropic.MessageParam[] } {
  const system: string[] = [];
  const messages: Anthropic.MessageParam[] = [];
  let pendingResults: Anthropic.ToolResultBlockParam[] = [];

  const flushResults = (): void => {
    if (!pendingResults.length) return;
    messages.push({ role: 'user', content: pendingResults });
    pendingResults = [];
  };

  for (const m of chat) {
    const role = String(m['role'] ?? '');
    const text = typeof m['content'] === 'string' ? m['content'] : m['content'] == null ? '' : JSON.stringify(m['content']);

    if (role === 'system') { if (text) system.push(text); continue; }

    if (role === 'tool') {
      pendingResults.push({ type: 'tool_result', tool_use_id: String(m['tool_call_id'] ?? ''), content: text || '(no result)' });
      continue;
    }
    flushResults();

    if (role === 'assistant') {
      const blocks: Anthropic.ContentBlockParam[] = [];
      if (text.trim()) blocks.push({ type: 'text', text });
      for (const c of (m['tool_calls'] as Array<Record<string, unknown>> | undefined) ?? []) {
        const fn = (c['function'] ?? c) as Record<string, unknown>;
        let input: unknown = {};
        try { input = JSON.parse(String(fn['arguments'] ?? '{}')); } catch { input = {}; }
        blocks.push({ type: 'tool_use', id: String(c['id'] ?? ''), name: String(fn['name'] ?? ''), input: (input ?? {}) as Record<string, unknown> });
      }
      if (blocks.length) messages.push({ role: 'assistant', content: blocks });
      continue;
    }

    if (text.trim()) messages.push({ role: 'user', content: text });
  }
  flushResults();
  return { system: system.join('\n\n'), messages };
}

/** The reply's text, from its `text` blocks only (thinking and tool blocks are not the answer). */
function textOf(content: Anthropic.ContentBlock[]): string {
  return content.filter((b): b is Anthropic.TextBlock => b.type === 'text').map((b) => b.text).join('');
}

/** Every input token billed: uncached plus cache writes plus cache reads. */
function usageOf(u: Anthropic.Usage): { inputTokens: number; outputTokens: number } {
  return {
    inputTokens: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
    outputTokens: u.output_tokens ?? 0,
  };
}

/** A declined request is an error, never an empty success: callers fall back to rules. */
function assertAnswered(r: Anthropic.Message): void {
  if (r.stop_reason === 'refusal') {
    const category = (r as unknown as { stop_details?: { category?: string | null } }).stop_details?.category;
    throw new Error(`Claude declined the request${category ? ` (${category})` : ''}`);
  }
}

class AiProvider {
  private readonly client: Anthropic | null;
  private readonly model: string;

  constructor() {
    const apiKey = process.env['CLAUDE_API_KEY'] ?? '';
    this.model = process.env['CLAUDE_MODEL'] || DEFAULT_MODEL;
    this.client = apiKey ? new Anthropic({ apiKey, maxRetries: MAX_RETRIES, timeout: DEFAULT_TIMEOUT_MS }) : null;
    if (!this.client) {
      logger.warn('ai-provider: CLAUDE_API_KEY not set, AI completions disabled, falling back to rule-based analysis');
    }
  }

  isEnabled(): boolean {
    return this.client !== null;
  }

  private requireClient(): Anthropic {
    if (!this.client) throw new Error('AI provider is not configured. Set CLAUDE_API_KEY to enable AI features.');
    return this.client;
  }

  async complete(
    messages: AiMessage[],
    opts: AiCompletionOptions & { effort?: Effort } = {},
  ): Promise<AiCompletionResult> {
    const client = this.requireClient();
    const start = Date.now();
    const { system, messages: claudeMessages } = toClaudeMessages(messages as unknown as ChatMessage[]);
    const systemPrompt = [opts.systemPrompt ?? '', system].filter(Boolean).join('\n\n');

    try {
      // Adaptive thinking (the model's default) at `low` effort unless the caller asks for
      // more: classification and extraction need little thinking, and it costs latency.
      const response = await client.messages.create({
        model: this.model,
        max_tokens: (opts.maxTokens ?? DEFAULT_MAX_TOKENS) + THINKING_HEADROOM,
        ...(systemPrompt ? { system: systemPrompt } : {}),
        messages: claudeMessages,
        output_config: {
          effort: opts.effort ?? 'low',
          ...(opts.jsonSchema ? { format: { type: 'json_schema' as const, schema: opts.jsonSchema.schema } } : {}),
        },
      } as Anthropic.MessageCreateParamsNonStreaming);
      assertAnswered(response);
      if (response.stop_reason === 'max_tokens') {
        logger.warn(`ai-provider: reply cut off at max_tokens (${(opts.maxTokens ?? DEFAULT_MAX_TOKENS) + THINKING_HEADROOM})`);
      }
      return {
        content: textOf(response.content),
        model: response.model,
        usage: usageOf(response.usage),
        durationMs: Date.now() - start,
      };
    } catch (err) {
      logger.error(`ai-provider: completion failed - ${err instanceof Error ? err.message : String(err)}`);
      throw err;
    }
  }

  /**
   * One chat turn with tools, for B Mate. Takes OpenAI-shaped chat messages (system, user,
   * assistant with `tool_calls`, `tool` results) and returns the assistant turn: text, tool
   * calls (arguments as a JSON string), or both.
   *
   * Thinking is `between_tools` (Claude Sonnet 5.5's lowest setting): B Mate keeps only text
   * and tool calls in its history, so thinking blocks could not be passed back, and with
   * `between_tools` leaving them out is allowed. The system prompt and tools are cached.
   */
  async chatWithTools(
    messages: Array<Record<string, unknown>>,
    tools: Array<{ name: string; description: string; parameters: Record<string, unknown> }>,
    opts: { maxTokens?: number; temperature?: number; timeoutMs?: number; /** Steer to this one tool. */ forceTool?: string; /** Steer to calling some tool. */ requireTool?: boolean } = {},
  ): Promise<{
    content: string;
    toolCalls: Array<{ id: string; name: string; arguments: string }>;
    model: string;
    usage: { inputTokens: number; outputTokens: number };
    /** Claude's stop reason. `max_tokens` means the reply (and any tool call in it) was cut off. */
    stopReason: string | null;
  }> {
    const client = this.requireClient();
    const { system, messages: claudeMessages } = toClaudeMessages(messages);

    // Forced tool choice is a 400 on this model: narrow the list and ask in the prompt instead.
    const offered = opts.forceTool ? tools.filter((t) => t.name === opts.forceTool) : tools;
    const steer = opts.forceTool
      ? `Answer now by calling the ${opts.forceTool} tool. Do not reply in plain text.`
      : opts.requireTool
        ? 'Answer now by calling one of the tools. Do not reply in plain text.'
        : '';

    const response = await client.messages.create({
      model: this.model,
      max_tokens: opts.maxTokens ?? DEFAULT_MAX_TOKENS,
      cache_control: { type: 'ephemeral' },
      ...(system || steer ? { system: [system, steer].filter(Boolean).join('\n\n') } : {}),
      messages: claudeMessages,
      ...(offered.length ? {
        tools: offered.map((t) => ({ name: t.name, description: t.description, input_schema: t.parameters as Anthropic.Tool.InputSchema })),
        tool_choice: { type: 'auto' as const },
      } : {}),
      thinking: { type: 'between_tools' },
      output_config: { effort: 'medium' },
    } as unknown as Anthropic.MessageCreateParamsNonStreaming, { timeout: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS });
    assertAnswered(response);

    return {
      content: textOf(response.content),
      toolCalls: response.content
        .filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use')
        .map((b) => ({ id: b.id, name: b.name, arguments: JSON.stringify(b.input ?? {}) })),
      model: response.model,
      usage: usageOf(response.usage),
      stopReason: response.stop_reason ?? null,
    };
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
