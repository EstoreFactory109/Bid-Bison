/**
 * The weekly report is assembled from parts — the watch block removed or kept,
 * the rotating slot swapped, the saved stat dropped on a nothing-saved tough
 * week. Each combination must still be well-formed email HTML: every table,
 * row and cell that opens also closes, or Outlook renders the rest of the email
 * inside a broken layout.
 */

import { describe, expect, it } from 'vitest';
import { WEEKLY_REPORT } from '../../config/lifecycle-flows.js';
import {
  loadFragment,
  loadTemplate,
  removeTableContaining,
  replaceBlock,
} from '../../services/email-template.service.js';

function balanced(html: string, tag: string): boolean {
  const opens = (html.match(new RegExp(`<${tag}[\\s>]`, 'gi')) ?? []).length;
  const closes = (html.match(new RegExp(`</${tag}>`, 'gi')) ?? []).length;
  return opens === closes;
}

describe('weekly report assembly keeps the HTML well-formed', () => {
  for (const file of [WEEKLY_REPORT.goodWeek, WEEKLY_REPORT.toughWeek]) {
    for (const watch of [true, false]) {
      for (const slot of [null, 1, 2, 3, 4, 5] as const) {
        it(`${file} · watch ${watch ? 'kept' : 'removed'} · slot ${slot ?? 'none'}`, () => {
          let html = loadTemplate(file).html;
          if (!watch) html = replaceBlock(html, 'WATCH BLOCK', '');
          html = replaceBlock(html, 'ROTATING SLOT', slot ? loadFragment(WEEKLY_REPORT.slots[slot]) : '');
          for (const tag of ['table', 'tr', 'td', 'p', 'a']) expect(balanced(html, tag), tag).toBe(true);
          expect(html.includes('{{watch_title}}')).toBe(watch);
        });
      }
    }
  }

  it('dropping the saved stat on a tough week leaves the rest intact', () => {
    const html = removeTableContaining(loadTemplate(WEEKLY_REPORT.toughWeek).html, '{{saved_week}}');
    expect(html).not.toContain('{{saved_week}}');
    expect(html).toContain('{{week_explanation}}');
    expect(html).toContain('{{spend}}');
    for (const tag of ['table', 'tr', 'td']) expect(balanced(html, tag), tag).toBe(true);
  });

  it('every block the report relies on is present in both templates', () => {
    for (const file of [WEEKLY_REPORT.goodWeek, WEEKLY_REPORT.toughWeek]) {
      const html = loadTemplate(file).html;
      expect(replaceBlock(html, 'WATCH BLOCK', '')).not.toBe(html);
      expect(replaceBlock(html, 'ROTATING SLOT', '')).not.toBe(html);
    }
  });
});
