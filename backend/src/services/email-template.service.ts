/**
 * Loads and fills the lifecycle email templates in backend/email-templates/.
 *
 * Each file is a finished HTML email from the lifecycle spec. Its subject line
 * and preheader live in HTML comments at the top, build notes in comments next
 * to the part they apply to, and merge fields are written {{field_name}}.
 *
 * Rendering is all-or-nothing on purpose (spec global rule 5, "missing data
 * means hold, not fallback"): if any field the template uses is empty, render
 * returns the list of missing fields instead of an email, and the caller holds
 * the send. A half-filled email ("your audit found 0 keywords") is worse than none.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { appendUtm } from '../utils/lifecycle-links.util.js';

// src/services → backend/email-templates, and the same from dist/services, so
// it resolves whether run by tsx in dev or from the compiled build.
const TEMPLATES_DIR =
  process.env['EMAIL_TEMPLATES_DIR'] ?? fileURLToPath(new URL('../../email-templates/', import.meta.url));

export interface EmailTemplate {
  file: string;
  subject: string;
  preheader: string;
  html: string;
}

export type MergeFields = Record<string, string | number | null | undefined>;

export type RenderResult =
  | { ok: true; subject: string; html: string }
  | { ok: false; missing: string[] };

const cache = new Map<string, EmailTemplate>();

const COMMENT = /<!--[\s\S]*?-->/g;
// The old Bid Bison text wordmark (and its "by eStore Factory" line) a template
// written before Dec 2026 may still carry in its header. renderTemplate always
// swaps it for the eStore Factory logo, so no email can go out with it.
const WORDMARK =
  /<!--\s*Swap this text wordmark[\s\S]*?-->\s*<span[^>]*>Bid<span[^>]*>Bison<\/span><\/span>(<div[^>]*>by eStore Factory<\/div>)?/g;
/** Same markup as mail.service esfLogoImg(): the inline (CID) eStore Factory logo, attached by send(). */
export const ESF_LOGO_IMG =
  '<img src="cid:esf-logo@estorefactory" width="200" alt="eStore Factory" style="display:block;width:200px;height:auto;border:0;outline:none;text-decoration:none;">';
const PLACEHOLDER = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;

function commentValue(html: string, label: string): string | null {
  const m = html.match(new RegExp(`<!--\\s*${label}:\\s*([\\s\\S]*?)\\s*-->`, 'i'));
  return m?.[1]?.trim() || null;
}

/** Reads a template (path relative to email-templates/), cached after first read. */
export function loadTemplate(file: string): EmailTemplate {
  const cached = cache.get(file);
  if (cached) return cached;

  const html = readFileSync(join(TEMPLATES_DIR, file), 'utf8');
  const subject = commentValue(html, 'Subject');
  if (!subject) throw new Error(`email template ${file} has no "Subject:" comment`);

  const template: EmailTemplate = { file, subject, preheader: commentValue(html, 'Preheader') ?? '', html };
  cache.set(file, template);
  return template;
}

/**
 * Replaces an optional block — everything from its `<!-- NAME ... -->` comment
 * through `<!-- END NAME -->` — with `content` ('' removes it). The weekly report
 * marks its WATCH BLOCK and ROTATING SLOT this way. A template without the
 * block is returned unchanged.
 */
export function replaceBlock(html: string, name: string, content: string): string {
  const open = html.search(new RegExp(`<!--\\s*${name}\\b`));
  if (open === -1) return html;
  const endMarker = new RegExp(`<!--\\s*END ${name}\\s*-->`);
  const rest = html.slice(open);
  const close = rest.search(endMarker);
  if (close === -1) return html;
  const closeLen = rest.slice(close).match(endMarker)![0].length;
  return html.slice(0, open) + content + html.slice(open + close + closeLen);
}

/** Removes the innermost `<table>` around `needle` (a stat block built round one field). */
export function removeTableContaining(html: string, needle: string): string {
  const at = html.indexOf(needle);
  const start = at === -1 ? -1 : html.lastIndexOf('<table', at);
  const end = at === -1 ? -1 : html.indexOf('</table>', at);
  if (start === -1 || end === -1) return html;
  return html.slice(0, start) + html.slice(end + '</table>'.length);
}

const fragments = new Map<string, string>();

/** A partial template with no subject of its own — the weekly report's rotating slots. */
export function loadFragment(file: string): string {
  let html = fragments.get(file);
  if (html === undefined) {
    html = readFileSync(join(TEMPLATES_DIR, file), 'utf8');
    fragments.set(file, html);
  }
  return html;
}

/** Every {{field}} name used in `text`. */
export function placeholdersIn(text: string): string[] {
  return [...new Set([...text.matchAll(PLACEHOLDER)].map((m) => m[1]!))];
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function isMissing(value: MergeFields[string]): boolean {
  return value === null || value === undefined || String(value).trim() === '';
}

/**
 * Fills a template. Build-note comments are stripped (they are for us, not the
 * recipient). Values are HTML-escaped in the body and inserted raw in the
 * subject. With `utm`, every absolute link is tagged except those starting with
 * one of `skipUtmFor` (our own API: tracked and unsubscribe links). The header
 * logo is the eStore Factory logo; an old text wordmark is replaced by it.
 */
export function renderTemplate(
  template: EmailTemplate,
  fields: MergeFields,
  opts: { utm?: Record<string, string>; skipUtmFor?: string[] } = {},
): RenderResult {
  const branded = template.html.replace(WORDMARK, ESF_LOGO_IMG);
  const body = branded.replace(COMMENT, '');

  const used = [...new Set([...placeholdersIn(body), ...placeholdersIn(template.subject)])];
  const missing = used.filter((name) => isMissing(fields[name]));
  if (missing.length) return { ok: false, missing };

  const subject = template.subject
    .replace(PLACEHOLDER, (_m, name: string) => String(fields[name]))
    .replace(/\s+/g, ' ')
    .trim();

  let html = body.replace(PLACEHOLDER, (_m, name: string) => escapeHtml(String(fields[name])));

  if (opts.utm) {
    const utm = opts.utm;
    const skip = opts.skipUtmFor ?? [];
    html = html.replace(/href="(https?:\/\/[^"]+)"/g, (whole, url: string) =>
      skip.some((prefix) => url.startsWith(prefix)) ? whole : `href="${appendUtm(url, utm, '&amp;')}"`,
    );
  }

  return { ok: true, subject, html };
}
