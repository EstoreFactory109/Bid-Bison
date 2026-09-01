/**
 * READ-ONLY diagnostic — Phase 0 of the Mon/Thu email-flood investigation.
 *
 * Counts BullMQ job schedulers ("repeatables") per queue and, using the pending
 * repeat job of each scheduler (whose `data` carries userId/marketplaceId), groups
 * them per tenant to reveal how many DUPLICATE schedulers exist for what should be
 * a single daily job.
 *
 * Root cause under test: makeDailyJobId() bakes YYYY-MM-DD into the jobId, and
 * BullMQ derives a scheduler's key from md5("name:jobId:endDate:tz:pattern")
 * (node_modules/bullmq/dist/cjs/classes/repeat.js:170-177). A new date therefore
 * creates a NEW scheduler instead of replacing the old one, and the old one keeps
 * firing forever.
 *
 * Performs no writes to queue state. Delete this file after running.
 */
import 'dotenv/config';
import IORedis from 'ioredis';
import { Queue } from 'bullmq';

const QUEUES = [
  'recommendation-generation',
  'rule-evaluation',
  'campaign-sync',
  'report-sync',
  'targeting-sync',
  // controls: these already use date-free ids, so they should show no duplicates
  'bid-sync',
  'token-refresh',
] as const;

const DATE_FREE_CONTROL = new Set(['bid-sync', 'token-refresh']);

const connection = new IORedis({
  host: process.env['REDIS_HOST'] ?? '127.0.0.1',
  port: Number(process.env['REDIS_PORT'] ?? '6379'),
  password: process.env['REDIS_PASSWORD'] || undefined,
  db: Number(process.env['REDIS_DB'] ?? '0'),
  tls: process.env['REDIS_TLS'] !== 'false' ? { rejectUnauthorized: false } : undefined,
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

function tenantKey(name: string, data: Record<string, unknown>): string {
  const parts = [
    String(data['userId'] ?? '?'),
    String(data['marketplaceId'] ?? '-'),
  ];
  if (data['adType']) parts.push(String(data['adType']));
  return `${name} | user=${parts[0]} mkt=${parts[1]}${parts[2] ? ` ${parts[2]}` : ''}`;
}

async function auditQueue(queueName: string) {
  // NOTE: deliberately not calling q.close() — these Queue instances share one
  // externally-owned IORedis connection, and closing one tears it down for the rest.
  // The single connection is quit once in main().
  const q = new Queue(queueName, { connection });
  {
    const total = await q.getJobSchedulersCount();

    // Every live scheduler keeps exactly one pending delayed job carrying the job
    // template's data — that is where userId/marketplaceId are readable.
    const delayed = await q.getDelayed(0, -1);
    const repeats = delayed.filter((j) => j.opts?.repeatJobKey || String(j.id ?? '').startsWith('repeat:'));

    const groups = new Map<string, { count: number; patterns: Set<string> }>();
    for (const j of repeats) {
      const key = tenantKey(j.name, (j.data ?? {}) as Record<string, unknown>);
      const g = groups.get(key) ?? { count: 0, patterns: new Set<string>() };
      g.count += 1;
      const pat = (j.opts as { repeat?: { pattern?: string } })?.repeat?.pattern;
      if (pat) g.patterns.add(pat);
      groups.set(key, g);
    }

    const counts = [...groups.values()].map((g) => g.count);
    const worst = counts.length ? Math.max(...counts) : 0;
    const dupTenants = [...groups.entries()].filter(([, g]) => g.count > 1);

    const flag = DATE_FREE_CONTROL.has(queueName)
      ? (worst > 1 ? '  <-- UNEXPECTED (control queue should be 1)' : '  (control: clean, as expected)')
      : (worst > 1 ? `  <-- DUPLICATED up to ${worst}x` : '');

    console.log(`\n=== ${queueName} ===${flag}`);
    console.log(`  schedulers in Redis (zcard):      ${total}`);
    console.log(`  pending repeat jobs inspected:    ${repeats.length}`);
    console.log(`  distinct tenant/job combinations: ${groups.size}`);
    console.log(`  max schedulers for one combo:     ${worst}`);
    console.log(`  combos with >1 scheduler:         ${dupTenants.length}`);

    for (const [key, g] of dupTenants.sort((a, b) => b[1].count - a[1].count).slice(0, 10)) {
      console.log(`      ${String(g.count).padStart(4)}x  ${key}  patterns={${[...g.patterns].join(', ')}}`);
    }
    if (dupTenants.length > 10) console.log(`      ... and ${dupTenants.length - 10} more combos`);

    return { queueName, total, worst, dupCombos: dupTenants.length };
  }
}

async function main() {
  console.log('BullMQ scheduler duplication audit (READ-ONLY)');
  console.log(`redis=${process.env['REDIS_HOST']}:${process.env['REDIS_PORT'] ?? 6379} db=${process.env['REDIS_DB'] ?? 0}`);

  const results = [];
  for (const name of QUEUES) {
    try {
      results.push(await auditQueue(name));
    } catch (e) {
      console.log(`\n=== ${name} ===\n  ERROR: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log('\n--------------------------- SUMMARY ---------------------------');
  console.log('queue                        schedulers   worst-dup   dup-combos');
  for (const r of results) {
    console.log(
      `${r.queueName.padEnd(28)} ${String(r.total).padStart(10)} ${String(r.worst).padStart(11)} ${String(r.dupCombos).padStart(12)}`,
    );
  }

  await connection.quit();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
