/**
 * bmate-reply-checks.service.ts
 *
 * Checks on B Mate's final reply, in code (the prompt alone was not enough):
 *  - every figure it states on a product row (a line naming an ASIN or SKU) must appear in a
 *    tool result of this chat (That Mouse, 6 Nov: stock and units no lookup had returned);
 *  - a lookup that came back with a `data_conflict` must be reported as not reliable, never as
 *    a confident answer (That Mouse, 7 Nov);
 *  - "continue" picks up the change cards left over from the previous request.
 * All pure, for the tests.
 */

const ASIN_RE = /\bB0[A-Z0-9]{8}\b/g;

/** Numbers as they could be written in a reply: 1,234.50 / £12 / 45 / 12.5%. */
const NUM_RE = /(?<![\w.])-?\d{1,3}(?:,\d{3})+(?:\.\d+)?(?![\w])|(?<![\w.])-?\d+(?:\.\d+)?(?![\w])/g;

/** Every number found in the tool results, by how many decimals it is shown with (0, 1, 2). */
export function figuresIn(toolResults: string[]): Array<Set<string>> {
  const sets = [new Set<string>(), new Set<string>(), new Set<string>()];
  for (const text of toolResults) {
    for (const m of text.match(/-?\d+(?:\.\d+)?/g) ?? []) {
      const n = Number(m);
      if (!Number.isFinite(n)) continue;
      for (let d = 0; d <= 2; d++) sets[d]!.add(n.toFixed(d));
    }
  }
  return sets;
}

/**
 * Figures on product lines of the reply that no tool result holds. A product line names an
 * ASIN or one of the given SKUs; identifiers, dates and "30 days"-style periods are not figures.
 */
export function unsupportedFigures(reply: string, toolResults: string[], skus: string[] = []): Array<{ line: string; figure: string }> {
  const known = figuresIn(toolResults);
  const skuList = skus.filter((s) => s.length >= 4).sort((a, b) => b.length - a.length);
  const out: Array<{ line: string; figure: string }> = [];
  for (const raw of reply.split('\n')) {
    const hasAsin = new RegExp(ASIN_RE.source).test(raw);
    const sku = skuList.find((s) => raw.includes(s));
    if (!hasAsin && !sku) continue;
    let line = raw.replace(ASIN_RE, ' ');
    for (const s of skuList) line = line.split(s).join(' ');
    line = line
      .replace(/\b\d{4}-\d{2}-\d{2}\b/g, ' ')
      .replace(/\b\d+\s*(?:days?|d|weeks?|months?)\b/gi, ' ')
      .replace(/\b\d+(?:st|nd|rd|th)\b/gi, ' ');
    for (const m of line.match(NUM_RE) ?? []) {
      const plain = m.replace(/,/g, '');
      const decimals = Math.min(2, (plain.split('.')[1] ?? '').length);
      const n = Number(plain);
      if (!Number.isFinite(n)) continue;
      if (!known[decimals]!.has(n.toFixed(decimals))) out.push({ line: raw.trim().slice(0, 200), figure: m });
    }
  }
  return out;
}

/** The one extra instruction sent when figures are not supported. */
export function unsupportedFiguresInstruction(found: Array<{ line: string; figure: string }>): string {
  const list = found.slice(0, 20).map((f) => `- ${f.figure} in: ${f.line}`).join('\n');
  return [
    'Your reply states figures that no lookup in this chat returned:',
    list,
    'Write the reply again. Replace each of these figures with "not available" and say in one line why (the lookup did not return it, or was cut off). Use a smaller lookup only if it is needed; never estimate.',
  ].join('\n');
}

/** Shown under a reply that still states figures no lookup returned. */
export function unsupportedFiguresWarning(found: Array<{ line: string; figure: string }>): string {
  const figs = [...new Set(found.map((f) => f.figure))].slice(0, 10).join(', ');
  return `Check before using: these figures were not in any lookup result and may be wrong: ${figs}. Ask me to look them up again.`;
}

/** The `data_conflict` notes in this turn's tool results. */
export function conflictsIn(toolResults: string[]): string[] {
  const out: string[] = [];
  for (const t of toolResults) {
    try {
      const v = JSON.parse(t) as { data_conflict?: { note?: string } };
      if (v?.data_conflict?.note) out.push(v.data_conflict.note);
    } catch { /* a cut result is not JSON: nothing to read */ }
  }
  return out;
}

/** True when the reply already tells the admin the answer is not reliable. */
export function acknowledgesConflict(reply: string): boolean {
  return /\b(not reliable|unreliable|contradict|conflict|does not match|doesn't match|inconsistent)\b/i.test(reply);
}

/**
 * The reply with the conflict stated first when the model did not state it. A table built on a
 * contradiction is not given as the answer.
 */
export function withConflictWarning(reply: string, notes: string[]): string {
  if (!notes.length || acknowledgesConflict(reply)) return reply;
  const lines = notes.map((n) => n.replace(/^NOT RELIABLE:\s*/, '').replace(/ Tell the admin.*$/, ''));
  const hasTable = /^\s*\|.*\|\s*$/m.test(reply);
  return [
    `This answer is not reliable: ${lines.join(' ')}`,
    hasTable ? 'The table below may be wrong for those products; check them in the Campaign Manager before acting on it.' : '',
    reply,
  ].filter(Boolean).join('\n\n');
}

/** "continue", "carry on", "do the rest": pick up what the last request left. */
export function isContinue(text: string): boolean {
  return /^\s*(please\s+)?(ok(ay)?,?\s+|yes,?\s+)?(continue|carry on|go on|keep going|do the rest|the rest|do the remaining( ones| parts)?|resume|finish (it|the rest)|proceed|next)\b[\s.!]*(please)?[\s.!]*$/i.test(text);
}

/** A change left over because one reply holds at most so many cards. */
export interface LeftoverPart { tool: string; arguments: string }

/** One line per leftover part, for the admin. */
export function leftoverLines(parts: LeftoverPart[]): string[] {
  return parts.map((p) => {
    let args: Record<string, unknown> = {};
    try { args = JSON.parse(p.arguments || '{}') as Record<string, unknown>; } catch { /* shown by tool name only */ }
    const bits = ['campaign_id', 'daily_budget', 'state', 'keyword_ids', 'campaign_name']
      .filter((k) => args[k] != null)
      .map((k) => `${k.replace(/_/g, ' ')} ${Array.isArray(args[k]) ? `${(args[k] as unknown[]).length} item(s)` : String(args[k])}`);
    return `- ${p.tool.replace(/_/g, ' ')}${bits.length ? ` (${bits.join(', ')})` : ''}`;
  });
}

/** What the model is told on "continue": the exact parts to propose now. */
export function continueInstruction(parts: LeftoverPart[]): string {
  return [
    'The admin said to continue. These parts of their previous request were not proposed yet (the card limit was reached). Propose them now with exactly these tools and arguments, then say in one line what they are:',
    ...parts.map((p) => `- ${p.tool} ${p.arguments}`),
  ].join('\n');
}
