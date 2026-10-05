/**
 * Tests for the cancel-flow link endpoints. The property that matters: opening
 * a link (GET) never changes anything — mail scanners open every link — and
 * only the POST the page submits does.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const confirm = vi.fn();
const reason = vi.fn();

vi.mock('../../services/lifecycle-cancel.service.js', () => ({
  lifecycleCancelService: {
    confirm: (...a: unknown[]) => confirm(...a),
    reason: (...a: unknown[]) => reason(...a),
  },
}));

const { lifecycleActionController } = await import('../../controllers/lifecycle-action.controller.js');

function mockRes() {
  return {
    statusCode: 0,
    body: '',
    status(code: number) { this.statusCode = code; return this; },
    send(payload: string) { this.body = payload; return this; },
  };
}

beforeEach(() => {
  confirm.mockResolvedValue({ ok: true, cancelDate: Date.parse('2026-11-04T00:00:00Z') / 1000 });
  reason.mockResolvedValue({ ok: true, cancelDate: null });
});

describe('lifecycle cancel links', () => {
  it('GET renders a self-submitting page and changes nothing', () => {
    const res = mockRes();
    lifecycleActionController.confirmPage({ query: { token: 'abc.def' } } as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('method="post"');
    expect(res.body).toContain('action="?token=abc.def"');
    expect(res.body).toContain('.submit()');
    expect(res.body).toContain('<noscript>');

    lifecycleActionController.reasonPage({ query: { token: 'abc.def' } } as never, mockRes() as never);
    expect(confirm).not.toHaveBeenCalled();
    expect(reason).not.toHaveBeenCalled();
  });

  it('POST confirm finalises and shows when access ends', async () => {
    const res = mockRes();
    await lifecycleActionController.confirm({ query: { token: 'abc.def' } } as never, res as never);
    expect(confirm).toHaveBeenCalledWith('abc.def');
    expect(res.body).toContain('Your cancellation is confirmed');
    expect(res.body).toContain('4 November 2026');
  });

  it('POST reason records it and thanks the user', async () => {
    const res = mockRes();
    await lifecycleActionController.reason({ query: { token: 'abc.def' } } as never, res as never);
    expect(reason).toHaveBeenCalledWith('abc.def');
    expect(res.body).toContain('Thank you');
  });

  it('answers 400 for a bad link and 410 for a cancellation that is over', async () => {
    const missing = mockRes();
    lifecycleActionController.confirmPage({ query: {} } as never, missing as never);
    expect(missing.statusCode).toBe(400);

    confirm.mockResolvedValue({ ok: false, reason: 'expired' });
    const gone = mockRes();
    await lifecycleActionController.confirm({ query: { token: 'abc.def' } } as never, gone as never);
    expect(gone.statusCode).toBe(410);
    expect(gone.body).toContain('Nothing was changed');
  });
});
