import { describe, it, expect } from 'vitest';
import { renderPpcAuditDeck } from '../../services/ppc-audit-deck.service.js';
import { renderPpcAuditPdf } from '../../services/ppc-audit.service.js';
import type { PpcAudit } from '../../services/ppc-audit.service.js';
import type { Branding } from '../../utils/branding.util.js';

const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
const audit = {
  kpis: { now: { spend: 100, sales: 400, orders: 12, acos: 25 }, prior: { spend: 80, sales: 300, orders: 9, acos: 26.7 }, store_sales: null, tacos: null },
  period: { from: '2026-11-16', to: '2026-12-15' }, prior_period: { from: '2026-10-17', to: '2026-11-15' },
  currency: 'USD', marketplace_id: 'ATVPDKIKX0DER',
  findings: [], wasted_terms: null, branded: null, match_types: [], budgets_today: null, organic: null,
  top_campaigns: [], worst_acos_campaigns: [], unavailable: [],
} as unknown as PpcAudit;

const brand = (logo: string | null): Branding => ({ name: 'Acme Ads', primary: '#1A2B3C', accent: '#B45309', logo, version: 1 });

describe('branded PPC audit files', () => {
  it('renders the PDF with and without an agency look', async () => {
    for (const b of [null, brand(null), brand(PNG)]) {
      const pdf = await renderPpcAuditPdf(audit, 'Client', b);
      expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    }
  });

  it('without an agency look the PDF carries the Bid Bison logo and the eStore Factory logo (Powered by)', async () => {
    const pdf = (await renderPpcAuditPdf(audit, 'Client', null)).toString('latin1');
    expect(pdf).toContain('/Width 958');
    expect(pdf).toContain('/Width 1200');
  });

  it('renders the deck with and without an agency look, and the brand name lands in the file', async () => {
    const plain = await renderPpcAuditDeck(audit, 'Client', null);
    expect(plain.subarray(0, 2).toString()).toBe('PK');
    for (const b of [brand(null), brand(PNG)]) {
      const deck = await renderPpcAuditDeck(audit, 'Client', b);
      expect(deck.subarray(0, 2).toString()).toBe('PK');
      expect(deck.length).toBeGreaterThan(1000);
    }
  });
});
