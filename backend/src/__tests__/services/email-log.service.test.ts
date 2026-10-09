/**
 * The Email Logs service: what a send records, the admin list, and the 30-day purge.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const repo = {
  insert: vi.fn(),
  list: vi.fn(),
  deleteOlderThan: vi.fn(),
};
vi.mock('../../repositories/email-log.repository.js', () => ({ emailLogRepository: repo }));

const { emailLogService, lifecycleEmailName, EMAIL_LOG_RETENTION_DAYS } = await import('../../services/email-log.service.js');

beforeEach(() => {
  repo.insert.mockResolvedValue(undefined);
  repo.list.mockResolvedValue({ rows: [], total: 0 });
  repo.deleteOlderThan.mockResolvedValue(0);
});

describe('lifecycleEmailName', () => {
  it('names lifecycle emails readably', () => {
    expect(lifecycleEmailName('flow2_email01')).toBe('Flow 2 · Email 01');
    expect(lifecycleEmailName('flow4_email03a')).toBe('Flow 4 · Email 03a');
    expect(lifecycleEmailName('flow5_weekly_2026-10-05')).toBe('Flow 5 · Weekly report');
    expect(lifecycleEmailName('something_else')).toBe('something_else');
  });
});

describe('record', () => {
  it('writes a sent row', async () => {
    await emailLogService.record({ emailName: 'OTP verification', to: 'jane@example.com', subject: 'Your code', ok: true });
    expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({
      recipient: 'jane@example.com', emailName: 'OTP verification', subject: 'Your code', status: 'sent', detail: null,
    }));
  });

  it('writes a failed row with the error message', async () => {
    await emailLogService.record({ emailName: 'Welcome', to: 'jane@example.com', subject: 'Hi', ok: false, error: new Error('SMTP down') });
    expect(repo.insert).toHaveBeenCalledWith(expect.objectContaining({ status: 'failed', detail: 'SMTP down' }));
  });

  it('accepts a single-address array or an address object', async () => {
    await emailLogService.record({ emailName: 'A', to: ['a@x.com'], subject: 's', ok: true });
    await emailLogService.record({ emailName: 'B', to: { name: 'B', address: 'b@x.com' }, subject: 's', ok: true });
    expect(repo.insert.mock.calls.map((c) => (c[0] as { recipient: string }).recipient)).toEqual(['a@x.com', 'b@x.com']);
  });

  it('skips a send with no single recipient', async () => {
    await emailLogService.record({ emailName: 'X', to: ['a@x.com', 'b@x.com'], subject: 's', ok: true });
    await emailLogService.record({ emailName: 'X', to: undefined, subject: 's', ok: true });
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('never throws when the database write fails', async () => {
    repo.insert.mockRejectedValue(new Error('db down'));
    await expect(emailLogService.record({ emailName: 'X', to: 'a@x.com', subject: 's', ok: true })).resolves.toBeUndefined();
  });
});

describe('list', () => {
  it('clamps paging and drops an unknown status', async () => {
    repo.list.mockResolvedValue({ rows: [], total: 45 });
    const out = await emailLogService.list({ page: 0, pageSize: 1000, status: 'delivered', search: '  ' });
    expect(repo.list).toHaveBeenCalledWith({ search: undefined, from: undefined, to: undefined, status: undefined, page: 1, pageSize: 100 });
    expect(out.pagination).toEqual({ current_page: 1, per_page: 100, totalCount: 45, total_pages: 1 });
  });

  it('passes the filters through', async () => {
    await emailLogService.list({ search: ' jane ', from: 100, to: 200, status: 'failed', page: 2, pageSize: 10 });
    expect(repo.list).toHaveBeenCalledWith({ search: 'jane', from: 100, to: 200, status: 'failed', page: 2, pageSize: 10 });
  });
});

describe('purgeExpired', () => {
  it('deletes rows older than 30 days, chunk by chunk', async () => {
    repo.deleteOlderThan.mockResolvedValueOnce(5_000).mockResolvedValueOnce(120);
    const now = 1_800_000_000;
    expect(await emailLogService.purgeExpired(now)).toBe(5_120);
    expect(repo.deleteOlderThan).toHaveBeenCalledTimes(2);
    expect(repo.deleteOlderThan).toHaveBeenCalledWith(now - EMAIL_LOG_RETENTION_DAYS * 86_400, 5_000);
    expect(EMAIL_LOG_RETENTION_DAYS).toBe(30);
  });
});
