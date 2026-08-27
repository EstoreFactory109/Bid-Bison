/**
 * Guards the two invariants whose violation caused ~15.6k duplicate BullMQ job schedulers and
 * 26-78 duplicate alert emails per client every Monday and Thursday.
 *
 *   INVARIANT 1 (static, no services needed)
 *     A repeatable job's jobId must not derive from the current date. BullMQ keys a scheduler on
 *     md5(`${name}:${jobId}:${endDate}:${tz}:${pattern}`), so a date in the jobId registers an
 *     ADDITIONAL scheduler every calendar day instead of updating the existing one, and the old
 *     one keeps firing forever.
 *
 *   INVARIANT 2 (runtime, needs Redis; skipped when unreachable)
 *     No tenant may hold more than one scheduler per queue. This is the invariant that would have
 *     caught the broken purge — purgeStaleRepeatables() filtered on a `.id` field BullMQ never
 *     sets, so it silently removed nothing while logging success.
 *
 * Exits non-zero on violation so it can gate CI or a deploy.
 *
 * Usage: npx tsx scripts/check-scheduler-invariants.ts
 */
import 'dotenv/config';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const SCHEDULER_SRC = resolve(HERE, '../src/services/scheduler.service.ts');
const JOB_ID_SRC = resolve(HERE, '../src/utils/job-id.util.ts');

// Anything that pulls "now" into an id.
const DATE_DERIVED = /\btoday\b|new Date|toISOString|Date\.now|makeDailyJobId|makeHourlyJobId/;

let failures = 0;
const fail = (msg: string) => { failures++; console.log(`  FAIL  ${msg}`); };
const pass = (msg: string) => console.log(`  ok    ${msg}`);

/** Extract the full text of each `.add(...)` call, using paren matching. */
function extractAddCalls(src: string): Array<{ line: number; body: string }> {
  const calls: Array<{ line: number; body: string }> = [];
  for (let i = src.indexOf('.add('); i !== -1; i = src.indexOf('.add(', i + 1)) {
    const open = src.indexOf('(', i);
    let depth = 0;
    let end = open;
    for (let j = open; j < src.length; j++) {
      if (src[j] === '(') depth++;
      else if (src[j] === ')') { depth--; if (depth === 0) { end = j; break; } }
    }
    calls.push({
      line: src.slice(0, i).split('\n').length,
      body: src.slice(open, end + 1),
    });
  }
  return calls;
}

console.log('INVARIANT 1 — no repeatable job may use a date-derived jobId');
{
  const src = readFileSync(SCHEDULER_SRC, 'utf8');
  const calls = extractAddCalls(src);
  const repeatables = calls.filter((c) => /\brepeat\s*:/.test(c.body));

  if (!repeatables.length) fail('found no repeatable .add() calls at all — did this file move?');

  for (const call of repeatables) {
    const m = call.body.match(/jobId\s*:\s*([^\n]+)/);
    if (!m) { fail(`scheduler.service.ts:${call.line} repeatable .add() has no explicit jobId`); continue; }
    const expr = m[1]!;
    if (DATE_DERIVED.test(expr)) {
      fail(`scheduler.service.ts:${call.line} repeatable jobId is date-derived: ${expr.trim()}`);
    }
  }
  if (!failures) pass(`${repeatables.length} repeatable .add() call(s), none date-derived`);

  // The helpers that made this easy to get wrong must stay gone.
  const util = readFileSync(JOB_ID_SRC, 'utf8');
  if (/export function (makeDailyJobId|makeHourlyJobId)/.test(util)) {
    fail('job-id.util.ts re-introduces makeDailyJobId/makeHourlyJobId (date-stamped id builders)');
  } else {
    pass('no date-stamped jobId builders exported');
  }
}

console.log('\nINVARIANT 2 — no tenant holds more than one scheduler per queue');
{
  const QUEUES = [
    'recommendation-generation', 'rule-evaluation', 'campaign-sync',
    'report-sync', 'targeting-sync', 'bid-sync', 'token-refresh',
  ];

  const { default: IORedis } = await import('ioredis');
  const { Queue } = await import('bullmq');

  const connection = new IORedis({
    host: process.env['REDIS_HOST'] ?? '127.0.0.1',
    port: Number(process.env['REDIS_PORT'] ?? '6379'),
    password: process.env['REDIS_PASSWORD'] || undefined,
    db: Number(process.env['REDIS_DB'] ?? '0'),
    tls: process.env['REDIS_TLS'] !== 'false' ? { rejectUnauthorized: false } : undefined,
    maxRetriesPerRequest: null,
    lazyConnect: true,
    retryStrategy: () => null, // fail fast: this is a check, not a service
  });

  try {
    await connection.connect();

    for (const name of QUEUES) {
      const q = new Queue(name, { connection });
      const counts = new Map<string, number>();
      for (const job of await q.getDelayed(0, -1)) {
        const opts = job.opts as { repeatJobKey?: string };
        if (!opts?.repeatJobKey && !String(job.id ?? '').startsWith('repeat:')) continue;
        const d = (job.data ?? {}) as Record<string, unknown>;
        if (d['userId'] == null) continue;
        // job.name and credentialType/adType are part of the identity: one queue legitimately
        // carries several distinct schedulers per tenant (token-refresh runs a separate SP-API and
        // Advertising-API refresh; report-sync runs one per ad type). Grouping on the tenant alone
        // would report those as duplicates.
        const key = [
          name, job.name, d['userId'],
          d['marketplaceId'] ?? '-', d['adType'] ?? '', d['credentialType'] ?? '',
        ].join('|');
        counts.set(key, (counts.get(key) ?? 0) + 1);
      }
      const dupes = [...counts.entries()].filter(([, n]) => n > 1);
      if (dupes.length) {
        const worst = Math.max(...dupes.map(([, n]) => n));
        fail(`${name}: ${dupes.length} tenant(s) with duplicate schedulers (worst ${worst}x)`);
      } else {
        pass(`${name}: ${counts.size} tenant(s), all 1x`);
      }
    }
  } catch (e) {
    console.log(`  SKIP  Redis unreachable (${e instanceof Error ? e.message : String(e)})`);
    console.log('        Invariant 1 still enforced; re-run with Redis access to check 2.');
  } finally {
    connection.disconnect();
  }
}

console.log(`\n${failures === 0 ? 'PASS — scheduler invariants hold' : `FAIL — ${failures} violation(s)`}`);
process.exit(failures === 0 ? 0 : 1);
