import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';

const list = vi.fn();
vi.mock('../../services/email-log.service.js', () => ({
  emailLogService: { list: (...a: unknown[]) => list(...a) },
}));

const { emailLogController } = await import('../../controllers/email-log.controller.js');

function mockRes() {
  const res = { statusCode: 0, body: undefined as unknown } as Record<string, any>;
  res['status'] = vi.fn((c: number) => { res['statusCode'] = c; return res; });
  res['json'] = vi.fn((b: unknown) => { res['body'] = b; return res; });
  return res as unknown as Response & { statusCode: number; body: unknown };
}

beforeEach(() => {
  list.mockResolvedValue({ records: [], pagination: {} });
});

describe('admin email logs list', () => {
  it('parses the query string', async () => {
    const res = mockRes();
    await emailLogController.list({ query: { search: 'jane', from: '100', to: '200', status: 'sent', page: '2', 'per-page': '25' } } as unknown as Request, res);
    expect(list).toHaveBeenCalledWith({ search: 'jane', from: 100, to: 200, status: 'sent', page: 2, pageSize: 25 });
    expect(res.statusCode).toBe(200);
  });

  it('leaves out blank numbers', async () => {
    await emailLogController.list({ query: { from: '', page: 'x' } } as unknown as Request, mockRes());
    expect(list).toHaveBeenCalledWith(expect.objectContaining({ from: undefined, page: undefined }));
  });

  it('answers 500 when the query fails', async () => {
    list.mockRejectedValue(new Error('db down'));
    const res = mockRes();
    await emailLogController.list({ query: {} } as unknown as Request, res);
    expect(res.statusCode).toBe(500);
  });
});
