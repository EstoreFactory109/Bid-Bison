/**
 * How many Ads report requests one profile takes at once before Amazon says 429. For sizing
 * the queue loop (ADV_REPORTS_PER_PROFILE / ADV_PARALLEL_PER_PROFILE). Test account only.
 *
 *   npx ts-node src/scripts/probeAdvLimit.ts <userId> <marketplaceId> <profileId> [steps=10,20,40,80] [skip=0]
 *
 * Sends rounds of distinct requests (report type x day, so none is a 425 duplicate) all at
 * once, 30 s apart, and stops at the first round with a 429. Writes nothing to the DB: the
 * reports are only created on Amazon (and expire there).
 */
import 'dotenv/config';
import { getMasterPool, closeMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import { getAdvCredentials } from '../db/queries';
import { createAdvReport, buildAdvReportBody } from '../api/advApi';
import { closeQuietly } from '../utils/sql';
import { sleep } from '../utils/retry';

const SP_TYPES = ['spCampaigns', 'keywords', 'spSearchTerm', 'spTargeting', 'spAdvertisedProduct', 'campaignPlacement'];

async function main(): Promise<void> {
  const [userId, marketplaceId, profileId, stepsArg, skipArg] = process.argv.slice(2);
  if (!userId || !marketplaceId || !profileId) throw new Error('usage: probeAdvLimit <userId> <marketplaceId> <profileId> [steps]');
  const steps = (stepsArg ?? '10,20,40,80').split(',').map(Number).filter((n) => n > 0);

  const [rows] = await getMasterPool().execute<import('mysql2/promise').RowDataPacket[]>('SELECT db_name FROM users WHERE id = ?', [userId]);
  const dbName = String(rows[0]?.['db_name'] ?? '');
  if (!dbName) throw new Error('user not found');
  const conn = await connectUserDb(process.env.DB_HOST || '', process.env.DB_USER || '', process.env.DB_PASSWORD || '', dbName);
  try {
    const creds = await getAdvCredentials(conn, marketplaceId, profileId);
    if (!creds) throw new Error('no Ads credentials');

    // Distinct (type, day) pairs, newest day first.
    const combos: Array<{ type: string; day: string }> = [];
    for (let d = 2; d <= 95; d++) {
      const day = new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
      for (const type of SP_TYPES) combos.push({ type, day });
    }

    let next = Number(skipArg) || 0;
    for (const n of steps) {
      const batch = combos.slice(next, next + n);
      next += n;
      const started = Date.now();
      const results = await Promise.all(batch.map(async ({ type, day }) => {
        const body = buildAdvReportBody('SPONSORED_PRODUCTS', type, day, day);
        try {
          await createAdvReport(creds, body!);
          return 'accepted';
        } catch (err) {
          const status = (err as { response?: { status?: number } })?.response?.status;
          const data = JSON.stringify((err as { response?: { data?: unknown } })?.response?.data ?? '').slice(0, 160);
          return status === 425 ? 'duplicate (425)' : status === 429 ? '429' : `other ${status ?? ''} ${data}`;
        }
      }));
      const tally: Record<string, number> = {};
      for (const r of results) tally[r] = (tally[r] ?? 0) + 1;
      console.log(JSON.stringify({ sentAtOnce: n, ms: Date.now() - started, ...tally }));
      if (tally['429']) { console.log(`Amazon throttled at ${n} at once.`); break; }
      await sleep(30_000);
    }
  } finally {
    await closeQuietly(conn);
    await closeMasterPool();
  }
}

main().catch((err) => { console.error(String(err)); process.exit(1); });
