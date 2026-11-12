/**
 * html.util.ts — HTML escaping for text put into emails and server-rendered pages.
 * Leaf module: imports nothing.
 */

/** Escapes & < > and " (not '). Expects a string: a non-string throws, as `.replace` does. */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
