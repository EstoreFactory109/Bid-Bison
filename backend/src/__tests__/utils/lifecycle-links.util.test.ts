import { describe, expect, it } from 'vitest';
import { appendUtm, isLifecycleSource, lifecycleUtm } from '../../utils/lifecycle-links.util.js';

describe('lifecycle UTM tags', () => {
  const utm = lifecycleUtm('flow2_email03');

  it('uses the spec\'s source / medium / campaign values', () => {
    expect(utm).toEqual({ utm_source: 'email', utm_medium: 'lifecycle', utm_campaign: 'flow2_email03' });
  });

  it('appends to a bare URL, a URL with a query, and before a fragment', () => {
    expect(appendUtm('https://a.com/x', utm)).toBe(
      'https://a.com/x?utm_source=email&utm_medium=lifecycle&utm_campaign=flow2_email03',
    );
    expect(appendUtm('https://a.com/x?p=1', utm)).toBe(
      'https://a.com/x?p=1&utm_source=email&utm_medium=lifecycle&utm_campaign=flow2_email03',
    );
    expect(appendUtm('https://a.com/x#top', utm)).toBe(
      'https://a.com/x?utm_source=email&utm_medium=lifecycle&utm_campaign=flow2_email03#top',
    );
  });

  it('can join with &amp; for use inside an HTML attribute', () => {
    expect(appendUtm('https://a.com/x', utm, '&amp;')).toBe(
      'https://a.com/x?utm_source=email&amp;utm_medium=lifecycle&amp;utm_campaign=flow2_email03',
    );
  });

  it('never tags a URL twice', () => {
    const once = appendUtm('https://a.com/x', utm);
    expect(appendUtm(once, utm)).toBe(once);
  });

  it('recognises lifecycle email keys and nothing from the older sequence', () => {
    for (const k of ['flow1_email01', 'flow4_email03a', 'flow5_weekly']) expect(isLifecycleSource(k)).toBe(true);
    for (const k of ['email1', 'email4', 'integration-complete', 'flow1']) expect(isLifecycleSource(k)).toBe(false);
  });
});

describe('weekly report UTM', () => {
  it('is flow5_weekly, plus utm_content for the rotating slot', () => {
    expect(lifecycleUtm('flow5_weekly')).toEqual({ utm_source: 'email', utm_medium: 'lifecycle', utm_campaign: 'flow5_weekly' });
    expect(lifecycleUtm('flow5_weekly_slot3')).toEqual({
      utm_source: 'email', utm_medium: 'lifecycle', utm_campaign: 'flow5_weekly', utm_content: 'slot3',
    });
    expect(isLifecycleSource('flow5_weekly_slot3')).toBe(true);
    expect(isLifecycleSource('flow5_weekly_slot9')).toBe(false);
  });
});

