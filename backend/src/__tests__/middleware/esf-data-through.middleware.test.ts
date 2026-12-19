import { describe, it, expect, vi, beforeEach } from 'vitest';

const getDataThrough = vi.fn();
vi.mock('../../services/esf-data-state.service.js', () => ({
  esfDataStateService: { getDataThrough: (...a: unknown[]) => getDataThrough(...a) },
  capToThrough: (end: string, through: string | null) => (through && end > through ? through : end),
}));
const { esfDataThroughMiddleware } = await import('../../middleware/esf-data-through.middleware.js');

const run = async (query: Record<string, string>) => {
  const req = { query: { ...query }, user: { id: '7' } } as never as { query: Record<string, string> };
  const headers: Record<string, string> = {};
  const res = { setHeader: (k: string, v: string) => { headers[k] = v; } };
  const next = vi.fn();
  await esfDataThroughMiddleware(req as never, res as never, next);
  expect(next).toHaveBeenCalledOnce();
  return { query: req.query, headers };
};

describe('esfDataThroughMiddleware', () => {
  beforeEach(() => getDataThrough.mockReset());

  it('never changes the range the user picked; says the data-up-to day in a header', async () => {
    getDataThrough.mockResolvedValue('2026-12-15');
    const asked = { start_date: '2026-11-18', end_date: '2026-12-17', prev_start_date: '2026-10-19', prev_end_date: '2026-11-17', marketplace_id: 'ATVPDKIKX0DER' };
    const { query, headers } = await run(asked);
    expect(query).toEqual(asked);
    expect(headers['X-Data-Through']).toBe('2026-12-15');
    expect(getDataThrough).toHaveBeenCalledWith(7, 'ATVPDKIKX0DER');
  });

  it('no header with no shared day, or a range ending on or before it', async () => {
    getDataThrough.mockResolvedValue(null);
    expect((await run({ start_date: '2026-12-01', end_date: '2026-12-17', marketplace_id: 'M' })).headers).toEqual({});
    getDataThrough.mockResolvedValue('2026-12-17');
    expect((await run({ start_date: '2026-12-01', end_date: '2026-12-10', marketplace_id: 'M' })).headers).toEqual({});
  });

  it('no user or marketplace: nothing read, no header', async () => {
    expect((await run({ end_date: '2026-12-17' })).headers).toEqual({});
    expect(getDataThrough).not.toHaveBeenCalled();
  });
});
