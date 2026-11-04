import { describe, expect, it } from 'vitest';
import { toAcquisitionColumns } from '../../utils/acquisition.util.js';

describe('toAcquisitionColumns', () => {
  it('flattens last-touch into the acq_* columns and keeps both touches raw', () => {
    const cols = toAcquisitionColumns({
      first_touch: { utm_source: 'google', utm_campaign: 'brand' },
      last_touch: { utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'uk_leadgen', fbclid: 'FB1' },
      fbp: 'fb.1.123.456',
      ip: '1.2.3.4',
      user_agent: 'UA',
    });
    expect(cols.acq_source).toBe('meta');
    expect(cols.acq_medium).toBe('paid');
    expect(cols.acq_campaign).toBe('uk_leadgen');
    expect(cols.fbclid).toBe('FB1');
    expect(cols.fbp).toBe('fb.1.123.456');
    expect(cols.signup_ip).toBe('1.2.3.4');
    expect(JSON.parse(cols.acquisition!)).toEqual({
      first_touch: { utm_source: 'google', utm_campaign: 'brand' },
      last_touch: { utm_source: 'meta', utm_medium: 'paid', utm_campaign: 'uk_leadgen', fbclid: 'FB1' },
    });
  });

  it('is "direct" with no raw blob when nothing identifies a source', () => {
    const cols = toAcquisitionColumns({ ip: '1.2.3.4' });
    expect(cols.acq_source).toBe('direct');
    expect(cols.acquisition).toBeNull();
    expect(cols.gclid).toBeNull();
  });

  it('falls back to the first-touch click id when the last touch has none', () => {
    expect(toAcquisitionColumns({ first_touch: { gclid: 'G1' }, last_touch: { utm_source: 'x' } }).gclid).toBe('G1');
  });

  it('drops unknown keys and non-strings, and clips oversize values', () => {
    const cols = toAcquisitionColumns({
      last_touch: { utm_source: 'a'.repeat(600), evil: 'x', utm_medium: 42 } as never,
    });
    expect(cols.acq_source).toHaveLength(255);
    expect(cols.acq_medium).toBeNull();
    expect(JSON.parse(cols.acquisition!).last_touch).not.toHaveProperty('evil');
  });

  it('treats a missing input as a direct signup', () => {
    expect(toAcquisitionColumns(undefined).acq_source).toBe('direct');
  });
});
