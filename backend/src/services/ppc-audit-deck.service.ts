/**
 * The PPC audit as a PowerPoint file (Aakaar list #92): the same audit as the PDF, one idea per
 * slide, ready to show a client. Content from utils/ppc-audit-deck.util.ts; this only draws it.
 * Kept 30 minutes per account, marketplace and period like the PDF (the audit is the slow part).
 */
import PptxDefault from 'pptxgenjs';
import type PptxGenJS from 'pptxgenjs';
import { userRepository } from '../repositories/user.repository.js';
import { TtlCache, noteIncomplete } from '../utils/memory-cache.util.js';
import { bare, type Branding } from '../utils/branding.util.js';
import { agencyBrandingService } from './agency-branding.service.js';
import { BIDBISON_REPORT_LOGO, ESF_REPORT_LOGO, POWERED_BY } from '../lib/report-logos.js';
import { getMarketplaceById } from '../utils/marketplace.data.js';
import { deckModel, type DeckSlide } from '../utils/ppc-audit-deck.util.js';
import { cachedPpcAudit, type AuditPeriod, type PpcAudit } from './ppc-audit.service.js';
import { makeCurrencyFmt } from './weekly-report-pdf.service.js';

/**
 * pptxgenjs is a CommonJS / ES dual package: plain node gives the class as the default export,
 * while tsx (dev) can hand back the module object with the class one level down. Take whichever.
 */
const PptxClass = ((PptxDefault as unknown as { default?: unknown }).default ?? PptxDefault) as unknown as new () => PptxGenJS;

const INK = '0F1923';
const MUTED = '64748B';
const ACCENT = 'F59E0B';
const SEVERITY_COLOR: Record<string, string> = { high: 'B91C1C', medium: 'B45309', info: '475569' };
interface DeckLook { ink: string; accent: string; name: string; logo: string | null; lockup: boolean }
const FONT = 'Calibri';
const W = 13.33;
const MARGIN = 0.6;

/** No agency branding: the Bid Bison logo, "Powered by" and the eStore Factory logo on a white card. */
function drawLockup(pptx: PptxGenJS, slide: ReturnType<PptxGenJS['addSlide']>): void {
  const x = MARGIN;
  const w = 2.4;
  slide.addShape(pptx.ShapeType.roundRect, { x, y: 5.45, w, h: 1.75, rectRadius: 0.08, fill: { color: 'FFFFFF' }, line: { color: 'FFFFFF' } });
  slide.addImage({ data: BIDBISON_REPORT_LOGO, x: x + (w - 1.23) / 2, y: 5.55, w: 1.23, h: 0.85 });
  slide.addText(POWERED_BY, { x, y: 6.45, w, h: 0.22, fontFace: FONT, fontSize: 8, charSpacing: 2, color: MUTED, align: 'center' });
  slide.addImage({ data: ESF_REPORT_LOGO, x: x + (w - 1.7) / 2, y: 6.72, w: 1.7, h: 1.7 * 175 / 1200 });
}

function drawSlide(pptx: PptxGenJS, s: DeckSlide, page: number, footer: string, look: DeckLook): void {
  const { ink, accent } = look;
  const slide = pptx.addSlide();
  slide.background = { color: 'FFFFFF' };
  if (s.kind === 'title') {
    slide.background = { color: ink };
    slide.addShape(pptx.ShapeType.rect, { x: MARGIN, y: 2.6, w: 1.2, h: 0.08, fill: { color: accent }, line: { color: accent } });
    slide.addText(s.title, { x: MARGIN, y: 2.8, w: W - 2 * MARGIN, h: 1.0, fontFace: FONT, fontSize: 44, bold: true, color: 'FFFFFF' });
    slide.addText(s.subtitle, { x: MARGIN, y: 3.9, w: W - 2 * MARGIN, h: 1.4, fontFace: FONT, fontSize: 18, color: 'CBD5E1', valign: 'top' });
    if (look.logo) slide.addImage({ data: look.logo, x: MARGIN, y: 6.2, w: 2.4, h: 0.9, sizing: { type: 'contain', w: 2.4, h: 0.9 } });
    else if (look.lockup) drawLockup(pptx, slide);
    else slide.addText(look.name, { x: MARGIN, y: 6.6, w: 6, h: 0.4, fontFace: FONT, fontSize: 14, bold: true, color: accent });
    return;
  }
  slide.addText(s.title, { x: MARGIN, y: 0.4, w: W - 2 * MARGIN, h: 0.8, fontFace: FONT, fontSize: 28, bold: true, color: ink });
  slide.addShape(pptx.ShapeType.rect, { x: MARGIN, y: 1.2, w: 0.9, h: 0.05, fill: { color: accent }, line: { color: accent } });
  slide.addText(`${footer}   ${page}`, { x: MARGIN, y: 7.0, w: W - 2 * MARGIN, h: 0.3, fontFace: FONT, fontSize: 10, color: '94A3B8', align: 'right' });

  if (s.kind === 'kpis') {
    const gap = 0.3;
    const cw = (W - 2 * MARGIN - gap * (s.cards.length - 1)) / s.cards.length;
    s.cards.forEach((c, i) => {
      const x = MARGIN + i * (cw + gap);
      slide.addShape(pptx.ShapeType.rect, { x, y: 1.8, w: cw, h: 2.2, fill: { color: 'F1F5F9' }, line: { color: 'E2E8F0' } });
      slide.addText(c.label, { x: x + 0.2, y: 1.95, w: cw - 0.4, h: 0.4, fontFace: FONT, fontSize: 13, bold: true, color: MUTED });
      slide.addText(c.value, { x: x + 0.2, y: 2.4, w: cw - 0.4, h: 0.9, fontFace: FONT, fontSize: 28, bold: true, color: ink, fit: 'shrink' });
      slide.addText(c.sub, { x: x + 0.2, y: 3.35, w: cw - 0.4, h: 0.5, fontFace: FONT, fontSize: 13, color: MUTED, fit: 'shrink' });
    });
    if (s.note) slide.addText(s.note, { x: MARGIN, y: 4.4, w: W - 2 * MARGIN, h: 0.5, fontFace: FONT, fontSize: 16, color: ink });
  } else if (s.kind === 'findings') {
    const rowH = 1.75;
    s.items.forEach((f, i) => {
      const y = 1.5 + i * rowH;
      slide.addShape(pptx.ShapeType.rect, { x: MARGIN, y, w: 0.08, h: rowH - 0.2, fill: { color: SEVERITY_COLOR[f.severity] ?? MUTED }, line: { color: SEVERITY_COLOR[f.severity] ?? MUTED } });
      slide.addText([
        { text: `${f.severity.toUpperCase()}  `, options: { bold: true, color: SEVERITY_COLOR[f.severity] ?? MUTED, fontSize: 12 } },
        { text: f.title, options: { bold: true, color: ink, fontSize: 18, breakLine: true } },
        { text: f.detail, options: { color: '334155', fontSize: 13, breakLine: true } },
        { text: `What to do: ${f.action}`, options: { color: ink, fontSize: 13, bold: true } },
      ], { x: MARGIN + 0.3, y, w: W - 2 * MARGIN - 0.3, h: rowH - 0.2, fontFace: FONT, valign: 'top', fit: 'shrink' });
    });
  } else if (s.kind === 'table') {
    let y = 1.5;
    if (s.note) { slide.addText(s.note, { x: MARGIN, y, w: W - 2 * MARGIN, h: 0.5, fontFace: FONT, fontSize: 14, color: MUTED }); y += 0.6; }
    const first = W - 2 * MARGIN - s.widths.reduce((t, n) => t + n, 0);
    const cell = (text: string, opts: Record<string, unknown>) => ({ text, options: { fontFace: FONT, fontSize: 13, ...opts } });
    const head = s.head.map((h, i) => cell(h, { bold: true, color: 'FFFFFF', fill: { color: ink }, align: i === 0 ? 'left' : 'right' }));
    const body = s.rows.map((r, ri) => r.map((v, i) => cell(v, { color: ink, align: i === 0 ? 'left' : 'right', fill: { color: ri % 2 ? 'F8FAFC' : 'FFFFFF' } })));
    slide.addTable([head, ...body] as never, { x: MARGIN, y, w: W - 2 * MARGIN, colW: [first, ...s.widths], rowH: 0.4, border: { type: 'solid', pt: 0.5, color: 'E2E8F0' } });
  } else {
    slide.addText(s.lines.map((l) => ({ text: l, options: { bullet: true, breakLine: true } })), {
      x: MARGIN, y: 1.6, w: W - 2 * MARGIN, h: 4.8, fontFace: FONT, fontSize: 20, color: ink, valign: 'top', paraSpaceAfter: 12,
    });
  }
}

/** The deck as a .pptx file. */
export async function renderPpcAuditDeck(audit: PpcAudit, accountName: string, brand: Branding | null = null): Promise<Buffer> {
  const look: DeckLook = brand ? { ink: bare(brand.primary), accent: bare(brand.accent), name: brand.name, logo: brand.logo, lockup: false }
    : { ink: INK, accent: ACCENT, name: 'Bid Bison', logo: null, lockup: Boolean(BIDBISON_REPORT_LOGO && ESF_REPORT_LOGO) };
  const money = makeCurrencyFmt(audit.currency, getMarketplaceById(audit.marketplace_id)?.currency_code ?? '');
  const slides = deckModel(audit, accountName, money);
  const pptx = new PptxClass();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = `PPC audit ${audit.period.from} to ${audit.period.to}`;
  pptx.company = look.name;
  const footer = `${look.name} PPC audit, ${audit.period.from} to ${audit.period.to}`;
  slides.forEach((s, i) => drawSlide(pptx, s, i + 1, footer, look));
  const out = await pptx.write({ outputType: 'nodebuffer' });
  return Buffer.isBuffer(out) ? out : Buffer.from(out as ArrayBuffer);
}

const deckCache = new TtlCache<Buffer>({ ttlMs: 30 * 60 * 1000, maxEntries: 100 });

/** The audit deck of a user's account; null when the user has no tenant database. */
export async function ppcAuditDeckForUser(userId: string, marketplaceId: string, per: AuditPeriod): Promise<Buffer | null> {
  const user = await userRepository.findById(userId);
  if (!user?.db_name) return null;
  const dbName = user.db_name;
  const brand = await agencyBrandingService.forAccount(userId);
  return deckCache.getOrLoad(`${dbName}:${marketplaceId}:${per.from}:${per.to}:b${brand?.version ?? 0}`, async () => {
    const audit = await cachedPpcAudit(dbName, marketplaceId, per);
    if (audit.unavailable.length) noteIncomplete();
    return renderPpcAuditDeck(audit, String(user.name ?? ''), brand);
  });
}
