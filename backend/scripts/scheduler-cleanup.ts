/**
 * Phase 3 — one-time cleanup of duplicate/stale BullMQ job schedulers.
 *
 * Background: repeatable jobIds used to embed the current date, so a new scheduler was minted every
 * calendar day while the old one kept firing; and purgeStaleRepeatables() filtered on a `.id` field
 * BullMQ never sets, so nothing was ever reclaimed. Result: ~15.6k live schedulers, up to 40 copies
 * of a single daily job, each firing independently (hence 26-78 duplicate alert digests per client
 * every Mon/Thu, and up to 40 concurrent LIVE rule-evaluation passes at noon).
 *
 * Strategy — SELECTIVE, not wipe-and-rebuild:
 *   For each queue, group schedulers by the tenant they belong to (read from the stored job
 *   template's data), then keep exactly ONE per group and delete the rest. Preference goes to the
 *   scheduler whose cron pattern matches what the current code generates (the jittered minute), so
 *   the survivor is the correct one and the stale pre-jitter `0 H * * *` entries are what get
 *   dropped. A group is NEVER emptied: if nothing matches the expected pattern, one is still kept
 *   and a warning is printed.
 *
 * This means no restart window and no gap in coverage: every tenant keeps a working schedule
 * throughout. When the app is next restarted with the fixed code, the now-working boot purge
 * replaces the survivors with stable-id schedulers, and nothing accumulates again.
 *
 * Usage:
 *   npx tsx scheduler-cleanup.ts            # DRY RUN — reports what it would delete, changes nothing
 *   npx tsx scheduler-cleanup.ts --apply    # actually deletes
 */
import 'dotenv/config';
import IORedis from 'ioredis';
import { Queue } from 'bullmq';

const APPLY = process.argv.includes('--apply');

// Mirrors jitterMinute() in src/services/scheduler.service.ts — must stay identical so the
// "expected pattern" computed here matches what the running scheduler produces.
function jitterMinute(seed: string, offset = 0): number {
  let h = 0;
  for (let i = 0; i < seed.length; i++) h = (Math.imul(31, h) + seed.charCodeAt(i)) | 0;
  return (Math.abs(h) + offset) % 60;
}

type Spec = {
  queue: string;
  hourField: string;
  seed: 'user' | 'user:mkt';
};

// Only the queues whose repeatables were built with a date-stamped jobId, plus bid-sync, which has
// a stable id but leaked one stale entry when its pattern changed and was never purged.
const SPECS: Spec[] = [
  { queue: 'recommendation-generation', hourField: '4',   seed: 'user:mkt' },
  { queue: 'rule-evaluation',           hourField: '12',  seed: 'user:mkt' },
  { queue: 'campaign-sync',             hourField: '9',   seed: 'user:mkt' },
  { queue: 'report-sync',               hourField: '11',  seed: 'user:mkt' },
  { queue: 'targeting-sync',            hourField: '*/4', seed: 'user' },
  { queue: 'bid-sync',                  hourField: '5',   seed: 'user' },
];

const connection = new IORedis({
  host: process.env['REDIS_HOST'] ?? '127.0.0.1',
  port: Number(process.env['REDIS_PORT'] ?? '6379'),
  password: process.env['REDIS_PASSWORD'] || undefined,
  db: Number(process.env['REDIS_DB'] ?? '0'),
  tls: process.env['REDIS_TLS'] !== 'false' ? { rejectUnauthorized: false } : undefined,
  maxRetriesPerRequest: null,
  lazyConnect: true,
});

type Row = { key: string; pattern: string; userId: string; marketplaceId: string; adType: string };

/**
 * Tenant identity comes from one of two places, in order:
 *   1. the scheduler's stored job template, and
 *   2. the scheduler's pending delayed job.
 *
 * (2) is required, not a nicety: schedulers created by older BullMQ versions persist only
 * { name, pattern } in their repeat hash and carry no template at all, yet they are fully live —
 * every one of the 86 such rule-evaluation entries still has a pending delayed job and still fires.
 * Attributing by template alone would skip them and leave real duplicates running.
 *
 * A scheduler with neither is inert: BullMQ only enqueues the next iteration when the current
 * delayed job is processed, so with no pending job it can never fire again. Those are left alone
 * (harmless clutter) and swept by the boot purge on the next restart.
 */
function readRows(
  schedulers: Array<Record<string, any>>,
  dataByKey: Map<string, Record<string, unknown>>,
): { rows: Row[]; viaTemplate: number; viaDelayed: number; inert: number } {
  const rows: Row[] = [];
  let viaTemplate = 0;
  let viaDelayed = 0;
  let inert = 0;

  for (const s of schedulers) {
    const key = String(s['key']);
    const templateData = (s['template']?.data ?? {}) as Record<string, unknown>;
    let data = templateData;
    let source: 'template' | 'delayed' | 'none' = templateData['userId'] != null ? 'template' : 'none';

    if (source === 'none') {
      const fromDelayed = dataByKey.get(key);
      if (fromDelayed?.['userId'] != null) {
        data = fromDelayed;
        source = 'delayed';
      }
    }

    if (source === 'none') { inert++; continue; }
    if (source === 'template') viaTemplate++; else viaDelayed++;

    rows.push({
      key,
      pattern: String(s['pattern'] ?? ''),
      userId: String(data['userId']),
      marketplaceId: data['marketplaceId'] != null ? String(data['marketplaceId']) : '',
      adType: data['adType'] != null ? String(data['adType']) : '',
    });
  }
  return { rows, viaTemplate, viaDelayed, inert };
}

async function cleanupQueue(spec: Spec) {
  const q = new Queue(spec.queue, { connection });
  const schedulers = (await q.getJobSchedulers(0, -1)) as unknown as Array<Record<string, any>>;

  // Map schedulerKey -> job data, harvested from each scheduler's pending delayed job.
  const dataByKey = new Map<string, Record<string, unknown>>();
  for (const job of await q.getDelayed(0, -1)) {
    const opts = job.opts as { repeatJobKey?: string };
    // Delayed iterations are named `repeat:<schedulerKey>:<millis>`.
    const key = opts?.repeatJobKey ?? String(job.id ?? '').split(':')[1] ?? '';
    if (key && job.data && typeof job.data === 'object') {
      dataByKey.set(key, job.data as Record<string, unknown>);
    }
  }

  const { rows, viaTemplate, viaDelayed, inert } = readRows(schedulers, dataByKey);

  // Group by the tenant identity this scheduler serves.
  const groups = new Map<string, Row[]>();
  for (const r of rows) {
    const gk = [r.userId, spec.seed === 'user' ? '' : r.marketplaceId, r.adType].join('|');
    const list = groups.get(gk) ?? [];
    list.push(r);
    groups.set(gk, list);
  }

  const toDelete: Row[] = [];
  let noExpectedMatch = 0;

  for (const [, list] of groups) {
    const first = list[0]!;
    const seed = spec.seed === 'user' ? first.userId : `${first.userId}:${first.marketplaceId}`;
    const expected = `${jitterMinute(seed)} ${spec.hourField} * * *`;

    const matching = list.filter((r) => r.pattern === expected);
    // Keep the correctly-patterned one when present; otherwise keep an arbitrary one so this
    // tenant is never left with no schedule at all.
    const keep = matching[0] ?? first;
    if (matching.length === 0) noExpectedMatch++;
    for (const r of list) if (r.key !== keep.key) toDelete.push(r);
  }

  console.log(`\n=== ${spec.queue} ===`);
  console.log(`  schedulers found     : ${schedulers.length}`);
  console.log(`  tenant groups        : ${groups.size}`);
  console.log(`  keeping              : ${groups.size}`);
  console.log(`  ${APPLY ? 'DELETING' : 'would delete'}           : ${toDelete.length}`);
  console.log(`  attributed via       : template=${viaTemplate} delayed-job=${viaDelayed}`);
  if (inert) {
    console.log(`  inert (no template, no pending job): ${inert}  <-- cannot fire; left for boot purge`);
  }
  if (noExpectedMatch) {
    console.log(`  WARNING: ${noExpectedMatch} group(s) had no scheduler matching the expected`);
    console.log(`           jittered pattern; kept one anyway so coverage is never lost.`);
  }

  let deleted = 0;
  if (APPLY && toDelete.length) {
    const results = await Promise.all(
      toDelete.map((r) => q.removeJobScheduler(r.key).catch(() => false)),
    );
    deleted = results.filter(Boolean).length;
    console.log(`  confirmed removed    : ${deleted}/${toDelete.length}`);
    if (deleted < toDelete.length) {
      console.log(`  WARNING: ${toDelete.length - deleted} deletions did not take effect`);
    }
  }

  return { queue: spec.queue, found: schedulers.length, keep: groups.size, planned: toDelete.length, deleted };
}

async function main() {
  console.log(APPLY ? '*** APPLY MODE — deletions WILL happen ***' : '--- DRY RUN — nothing will be modified ---');
  console.log(`redis=${process.env['REDIS_HOST']}:${process.env['REDIS_PORT'] ?? 6379} db=${process.env['REDIS_DB'] ?? 0}`);

  const results = [];
  for (const spec of SPECS) {
    try {
      results.push(await cleanupQueue(spec));
    } catch (e) {
      console.log(`\n=== ${spec.queue} ===\n  ERROR: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  console.log('\n------------------------------- SUMMARY -------------------------------');
  console.log('queue                             found      keep    ' + (APPLY ? 'deleted' : 'to-delete'));
  let totalFound = 0, totalKeep = 0, totalPlanned = 0, totalDeleted = 0;
  for (const r of results) {
    totalFound += r.found; totalKeep += r.keep; totalPlanned += r.planned; totalDeleted += r.deleted;
    console.log(
      `${r.queue.padEnd(32)} ${String(r.found).padStart(6)} ${String(r.keep).padStart(9)} ${String(APPLY ? r.deleted : r.planned).padStart(11)}`,
    );
  }
  console.log(`${'TOTAL'.padEnd(32)} ${String(totalFound).padStart(6)} ${String(totalKeep).padStart(9)} ${String(APPLY ? totalDeleted : totalPlanned).padStart(11)}`);

  if (!APPLY) console.log('\nRe-run with --apply to perform the deletions.');

  await connection.quit();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
