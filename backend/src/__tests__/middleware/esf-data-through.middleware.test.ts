import { describe, it, expect, vi, beforeEach } from 'vitest';

const getDataThrough = vi.fn();
vi.mock('../../services/esf-data-state.service.js', () => ({
  esfDataStateService: { getDataThrough: (...a: unknown[]) => getDataThrough(...a) },
  capToThrough: (end: string, through: string | null) => (through && end > through ? through : end),
}));
const { esfDataThroughMiddleware } = await import('../../middleware/esf-data-through.middleware.js');

const run = async (query: Record<string, string>) => {
  const req = { query, user: { id: '7' } } as never as { query: Record<string, string> };
  const next = vi.fn();
  await esfDataThroughMiddleware(req as never, {} as never, next);
  expect(next).toHaveBeenCalledOnce();
  return req.query;
};

describe('esfDataThroughMiddleware', () => {
  beforeEach(() => getDataThrough.mockReset());

  it('moves the window back so it ends on the shared day, keeping its length', async () => {
    getDataThrough.mockResolvedValue('2026-12-15');
    const q = await run({ start_date: '2026-11-18', end_date: '2026-12-17', prev_start_date: '2026-10-19', prev_end_date: '2026-11-17', marketplace_id: 'ATVPDKIKX0DER' });
    expect(q).toMatchObject({ start_date: '2026-11-16', end_date: '2026-12-15', prev_start_date: '2026-10-17', prev_end_date: '2026-11-15' });
    expect(getDataThrough).toHaveBeenCalledWith(7, 'ATVPDKIKX0DER');
  });

  it('leaves the request alone with no shared day, or one that is not earlier', async () => {
    getDataThrough.mockResolvedValue(null);
    expect(await run({ start_date: '2026-12-01', end_date: '2026-12-17', marketplace_id: 'M' })).toMatchObject({ end_date: '2026-12-17' });
    getDataThrough.mockResolvedValue('2026-12-17');
    expect(await run({ start_date: '2026-12-01', end_date: '2026-12-10', marketplace_id: 'M' })).toMatchObject({ start_date: '2026-12-01', end_date: '2026-12-10' });
  });
});
