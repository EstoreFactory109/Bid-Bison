import { describe, expect, it } from 'vitest';
import { DEFAULT_BRANDING, bare, contrast, logoProblem, normalizeBranding } from '../../utils/branding.util.js';

// 1x1 PNG
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

describe('normalizeBranding', () => {
  it('accepts a name and colours and upper-cases them', () => {
    const r = normalizeBranding({ name: ' Acme  Ads ', primary: '#1a2b3c', accent: '#b45309' });
    expect(r).toEqual({ value: { name: 'Acme Ads', primary: '#1A2B3C', accent: '#B45309', logo: null } });
  });

  it('needs a name', () => {
    expect('error' in normalizeBranding({ name: '  ' })).toBe(true);
  });

  it('refuses a name over 60 characters and turns dashes into hyphens', () => {
    expect('error' in normalizeBranding({ name: 'x'.repeat(61) })).toBe(true);
    const r = normalizeBranding({ name: 'Acme — Ads' });
    expect('value' in r && r.value.name).toBe('Acme - Ads');
  });

  it('refuses colours that are not #RRGGBB', () => {
    expect('error' in normalizeBranding({ name: 'A', primary: 'red' })).toBe(true);
    expect('error' in normalizeBranding({ name: 'A', accent: '#12345' })).toBe(true);
  });

  it('refuses a main colour too light for white text and an accent too light for white pages', () => {
    expect('error' in normalizeBranding({ name: 'A', primary: '#FFFF00' })).toBe(true);
    expect('error' in normalizeBranding({ name: 'A', accent: '#F5F5F5' })).toBe(true);
  });

  it('keeps the current values for what is missing, and the logo unless told otherwise', () => {
    const current = { name: 'Acme', primary: '#1A2B3C', accent: '#B45309', logo: PNG };
    expect(normalizeBranding({ accent: '#0F766E' }, current)).toEqual({ value: { ...current, accent: '#0F766E' } });
    const removed = normalizeBranding({ logo: '' }, current);
    expect('value' in removed && removed.value.logo).toBeNull();
    const nulled = normalizeBranding({ logo: null }, current);
    expect('value' in nulled && nulled.value.logo).toBeNull();
  });

  it('falls back to the Bid Bison colours when none were ever set', () => {
    const r = normalizeBranding({ name: 'Acme' });
    expect(r).toEqual({ value: { name: 'Acme', primary: DEFAULT_BRANDING.primary, accent: DEFAULT_BRANDING.accent, logo: null } });
  });
});

describe('logoProblem', () => {
  it('accepts a real PNG', () => {
    expect(logoProblem(PNG)).toBeNull();
  });

  it('refuses other types, bad bytes and big files', () => {
    expect(logoProblem('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=')).not.toBeNull();
    expect(logoProblem('https://example.com/logo.png')).not.toBeNull();
    expect(logoProblem(`data:image/png;base64,${Buffer.from('not an image at all').toString('base64')}`)).not.toBeNull();
    const big = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(300 * 1024)]);
    expect(logoProblem(`data:image/png;base64,${big.toString('base64')}`)).toMatch(/under/);
  });
});

describe('contrast and bare', () => {
  it('rates black on white at 21 and equal colours at 1', () => {
    expect(contrast('#000000', '#FFFFFF')).toBeCloseTo(21, 0);
    expect(contrast('#336699', '#336699')).toBeCloseTo(1, 5);
  });

  it('drops the hash', () => {
    expect(bare('#0F1923')).toBe('0F1923');
  });
});
