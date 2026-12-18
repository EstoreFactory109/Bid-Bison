import { describe, it, expect, afterEach } from 'vitest';
import type mysql from 'mysql2/promise';
import { isEsfLinked, resetEsfLinkedCache } from '../../utils/esfLinked';
import { getPhase1Events } from '../../db/queries';

const poolOf = (ids: number[], calls: { n: number }) => () => ({
  execute: async () => { calls.n++; return [ids.map((id) => ({ id }))]; },
}) as unknown as mysql.Pool;

describe('accounts linked to eStore Factory', () => {
  afterEach(() => { delete process.env.BIDBISON_SHARED_ORDERS; resetEsfLinkedCache(); });

  it('reads nothing while no shared-file wait is on', async () => {
    const calls = { n: 0 };
    expect(await isEsfLinked(7, poolOf([7], calls))).toBe(false);
    expect(calls.n).toBe(0);
  });

  it('knows linked accounts and caches them for 5 minutes', async () => {
    process.env.BIDBISON_SHARED_ORDERS = 'shared';
    const calls = { n: 0 };
    expect(await isEsfLinked(7, poolOf([7], calls), 1_000)).toBe(true);
    expect(await isEsfLinked(8, poolOf([7], calls), 2_000)).toBe(false);
    expect(calls.n).toBe(1);
    await isEsfLinked(8, poolOf([7], calls), 1_000 + 5 * 60_000);
    expect(calls.n).toBe(2);
  });

  it('a failed read means not linked (no wait)', async () => {
    process.env.BIDBISON_SHARED_ORDERS = 'shared';
    const pool = () => ({ execute: async () => { throw new Error('down'); } }) as unknown as mysql.Pool;
    expect(await isEsfLinked(7, pool)).toBe(false);
  });

  it('the wait is in the pending-events query only for a linked account', async () => {
    process.env.BIDBISON_SHARED_ORDERS = 'shared';
    const seen: string[] = [];
    const conn = { execute: async (q: string) => { seen.push(q); return [[]]; }, escape: (v: string) => `'${v}'` } as unknown as mysql.Connection;
    await getPhase1Events(conn, 'SP', 5);
    await getPhase1Events(conn, 'SP', 5, undefined, true);
    expect(seen[0]).not.toContain('get_flat_file_all_orders_data_by_order_date_general');
    expect(seen[1]).toContain("LOWER(event_name) = 'get_flat_file_all_orders_data_by_order_date_general'");
  });
});
