import { describe, expect, it, vi } from 'vitest';

vi.mock('../../repositories/email-log.repository.js', () => ({ emailLogRepository: {} }));

import { bodyOf } from '../../services/email-log.service.js';

describe('email log body (the View button)', () => {
  it('keeps the HTML exactly as sent', () => {
    const html = '<html><body><a href="https://x">Go</a></body></html>';
    expect(bodyOf(html, 'Go')).toBe(html);
  });
  it('stores a text-only email as escaped <pre>, never as live markup', () => {
    expect(bodyOf(undefined, 'Hi <b>there</b> & bye')).toBe(
      '<pre style="white-space:pre-wrap;font-family:Arial,sans-serif;font-size:14px">Hi &lt;b&gt;there&lt;/b&gt; &amp; bye</pre>',
    );
  });
  it('stores nothing for an empty email', () => {
    expect(bodyOf('', '  ')).toBeNull();
  });
});
