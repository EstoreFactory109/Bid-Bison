/**
 * One-time remediation: restore keyword bids that the day-parting executor drove to the floor.
 *
 * Background: dayparting-execution.worker.ts read the CURRENT bid from all_targeting_list each
 * cycle and multiplied it by the window multiplier. Because "window start" fires whenever no
 * history exists in the trailing 70 minutes, a keyword could be multiplied repeatedly against
 * an already-reduced bid (0.08 -> 0.04 -> 0.02). Separately, revert rows were written with
 * old_bid = boosted / new_bid = original, so the next cycle read them back inverted and
 * "reverted" bids back to the reduced value — an hourly ping-pong. Net effect on the affected
 * tenant: 45% of all writes landed at the $0.02 floor.
 *
 * Restore source — the old_bid on each keyword's EARLIEST day_parting_history_logs row. That is
 * the bid as it stood the first time day-parting ever touched the keyword, captured by the
 * worker itself before it modified anything.
 *
 * Explicitly NOT sp_targeting_report.keyword_bid: the pipeline re-stamps that column with the
 * bid current at download time whenever it re-fetches a report date, so rows dated before the
 * decay began still show post-decay values (verified: rows dated 2026-08-17 reading 0.02 for
 * keywords whose true pre-decay bid was 0.50). It is not a historical snapshot.
 *
 * Safety rails (all enforced in buildPlan, all reported):
 *   - only ever RAISES a bid; a target at or below the live bid is skipped
 *   - target must fall within [MIN_BID, MAX_BID] — anything outside is quarantined, not clamped
 *   - keyword must still exist and be ENABLED in all_targeting_list
 *   - --apply writes an audit row per keyword into day_parting_history_logs (remark below)
 *
 * PRECONDITION: adv_day_parting must not be ACTIVE for the tenant, or the executor will simply
 * re-decay whatever this restores. The script refuses to --apply while any ACTIVE row remains.
 *
 * Usage:
 *   npx tsx scripts/dayparting-bid-restore.ts <email>            # DRY RUN — writes nothing
 *   npx tsx scripts/dayparting-bid-restore.ts <email> --csv out.csv
 *   npx tsx scripts/dayparting-bid-restore.ts <email> --apply     # sends bids to Amazon
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { eq } from 'drizzle-orm';
import type { Pool, RowDataPacket } from 'mysql2/promise';
import { db } from '../src/config/db.js';
import { users } from '../src/db/schema.js';
import { getTenantPool } from '../src/lib/tenant-db.js';
import { AmazonAdvertisingClient } from '../src/lib/amazon-advertising.client.js';

const APPLY = process.argv.includes('--apply');
const email = process.argv[2] ?? '';
const csvIdx = process.argv.indexOf('--csv');
const csvPath = csvIdx > -1 ? process.argv[csvIdx + 1] : null;

const MIN_BID = 0.02;   // Amazon's floor
const MAX_BID = 5.00;   // sanity ceiling; nothing in this tenant's history exceeds 0.50
const EPSILON = 0.005;  // bids are 2dp; anything smaller is float noise
const AUDIT_REMARK = 'manual restore — reverted day-parting bid decay';

if (!email) {
  console.error('usage: npx tsx scripts/dayparting-bid-restore.ts <email> [--csv out.csv] [--apply]');
  process.exit(1);
}

type PlanRow = {
  keywordId: string;
  campaignId: string;
  campaignName: string;
  adGroupId: string;
  adGroupName: string;
  keywordText: string;
  matchType: string;
  currentBid: number;
  targetBid: number;
  status: string;
};

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * old_bid of each keyword's first history row. Uses MIN(id) rather than a window function —
 * ROW_NUMBER() over this table (687k rows on the affected tenant, no index on keyword_id)
 * does not complete in reasonable time.
 */
async function firstTouchBids(pool: Pool): Promise<Map<string, number>> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT l.keyword_id, l.old_bid AS first_bid
     FROM day_parting_history_logs l
     JOIN (SELECT keyword_id, MIN(id) AS mid
           FROM day_parting_history_logs
           WHERE keyword_id IS NOT NULL AND keyword_id <> ''
           GROUP BY keyword_id) m ON m.mid = l.id`,
  );
  return new Map(rows.map(r => [String(r['keyword_id']), Number(r['first_bid'] ?? 0)]));
}

async function liveTargeting(pool: Pool, marketplaceId: string): Promise<RowDataPacket[]> {
  const [rows] = await pool.query<RowDataPacket[]>(
    `SELECT keyword_id, MAX(keyword_bid) AS keyword_bid,
            MAX(COALESCE(keyword, targeting)) AS keyword_text, MAX(match_type) AS match_type,
            MAX(campaign_id) AS campaign_id, MAX(campaign_name) AS campaign_name,
            MAX(ad_group_id) AS ad_group_id, MAX(ad_group_name) AS ad_group_name
     FROM all_targeting_list
     WHERE marketplace_id = ? AND ad_keyword_status = 'ENABLED'
       AND keyword_id IS NOT NULL AND keyword_id <> ''
     GROUP BY keyword_id`,
    [marketplaceId],
  );
  return rows;
}

function buildPlan(targets: Map<string, number>, live: RowDataPacket[]) {
  const restore: PlanRow[] = [];
  const skipped = { noTarget: 0, alreadyOk: 0, wouldLower: 0, outOfRange: 0 };
  const quarantined: PlanRow[] = [];

  for (const r of live) {
    const keywordId = String(r['keyword_id']);
    const currentBid = Number(r['keyword_bid'] ?? 0);
    const raw = targets.get(keywordId);
    if (raw == null || raw <= 0) { skipped.noTarget++; continue; }

    const targetBid = round2(raw);
    const row: PlanRow = {
      keywordId,
      campaignId:   String(r['campaign_id'] ?? ''),
      campaignName: String(r['campaign_name'] ?? ''),
      adGroupId:    String(r['ad_group_id'] ?? ''),
      adGroupName:  String(r['ad_group_name'] ?? ''),
      keywordText:  String(r['keyword_text'] ?? ''),
      matchType:    String(r['match_type'] ?? ''),
      currentBid, targetBid, status: '',
    };

    if (targetBid < MIN_BID || targetBid > MAX_BID) {
      row.status = 'out-of-range'; skipped.outOfRange++; quarantined.push(row); continue;
    }
    if (targetBid <= currentBid + EPSILON) {
      if (targetBid < currentBid - EPSILON) skipped.wouldLower++; else skipped.alreadyOk++;
      continue;
    }
    row.status = 'restore';
    restore.push(row);
  }

  restore.sort((a, b) => (b.targetBid - b.currentBid) - (a.targetBid - a.currentBid));
  return { restore, skipped, quarantined };
}

// ─── main ─────────────────────────────────────────────────────────────────────

const [user] = await db.select().from(users).where(eq(users.email, email));
if (!user?.db_name) { console.error(`no tenant db for ${email}`); process.exit(1); }
const pool = getTenantPool(user.db_name);

console.log(`\n=== day-parting bid restore ${APPLY ? '[APPLY]' : '[DRY RUN]'} ===`);
console.log(`account: ${email}  (userId=${user.id}, db=${user.db_name})`);

const [advRows] = await pool.query<RowDataPacket[]>(
  `SELECT marketplace_id, SUM(status = 'ACTIVE' AND deleted_at IS NULL) AS active, COUNT(*) AS total
   FROM adv_day_parting GROUP BY marketplace_id`,
);
if (!advRows.length) { console.error('no adv_day_parting rows — nothing to restore against'); process.exit(1); }

const stillActive = advRows.reduce((s, r) => s + Number(r['active'] ?? 0), 0);
console.log(`adv_day_parting: ${advRows.map(r => `${r['marketplace_id']}=${r['total']} rows (${r['active']} ACTIVE)`).join(', ')}`);
if (stillActive > 0) {
  console.error(
    `\nREFUSING: ${stillActive} adv_day_parting row(s) are still ACTIVE. The executor would ` +
    `re-decay these bids within the hour. Pause them first, then re-run.`,
  );
  if (APPLY) process.exit(1);
  console.error('(dry run continues, but --apply is blocked until they are paused)\n');
}

const targets = await firstTouchBids(pool);
console.log(`first-touch targets recovered: ${targets.size} keywords`);

let grandTotal = 0;
const allRows: PlanRow[] = [];

for (const adv of advRows) {
  const marketplaceId = String(adv['marketplace_id']);
  const live = await liveTargeting(pool, marketplaceId);
  const { restore, skipped, quarantined } = buildPlan(targets, live);

  const uplift = restore.reduce((s, r) => s + (r.targetBid - r.currentBid), 0);
  const avgCur = restore.length ? restore.reduce((s, r) => s + r.currentBid, 0) / restore.length : 0;
  const avgTgt = restore.length ? restore.reduce((s, r) => s + r.targetBid, 0) / restore.length : 0;

  console.log(`\n--- marketplace ${marketplaceId} ---`);
  console.log(`live enabled keywords : ${live.length}`);
  console.log(`TO RESTORE            : ${restore.length}`);
  console.log(`  avg bid             : $${avgCur.toFixed(4)} -> $${avgTgt.toFixed(4)}`);
  console.log(`  total uplift        : $${uplift.toFixed(2)}`);
  console.log(`skipped — no history  : ${skipped.noTarget}`);
  console.log(`skipped — already ok  : ${skipped.alreadyOk}`);
  console.log(`skipped — would lower : ${skipped.wouldLower}`);
  console.log(`quarantined — range   : ${skipped.outOfRange}`);
  if (quarantined.length) {
    console.log('  quarantined sample  :', quarantined.slice(0, 5)
      .map(r => `${r.keywordId} -> $${r.targetBid}`).join(', '));
  }

  if (restore.length) {
    console.log('\n  largest 15 restores:');
    for (const r of restore.slice(0, 15)) {
      console.log(`    ${r.keywordId.padEnd(17)} $${r.currentBid.toFixed(2)} -> $${r.targetBid.toFixed(2)}  ` +
        `${r.matchType.padEnd(8)} ${r.campaignName.slice(0, 42)}`);
    }
    const buckets = new Map<string, number>();
    for (const r of restore) {
      const k = `$${r.currentBid.toFixed(2)} -> $${r.targetBid.toFixed(2)}`;
      buckets.set(k, (buckets.get(k) ?? 0) + 1);
    }
    console.log('\n  most common transitions:');
    for (const [k, v] of [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 10)) {
      console.log(`    ${k.padEnd(22)} x${v}`);
    }
  }

  allRows.push(...restore);
  grandTotal += restore.length;

  if (!APPLY || !restore.length) continue;

  // ── apply ──
  console.log(`\n  applying ${restore.length} bid updates via Amazon Advertising API...`);
  const client = new AmazonAdvertisingClient(user.db_name, marketplaceId);
  const results = await client.bulkUpdateKeywordBids(
    restore.map(r => ({ keywordId: r.keywordId, bid: r.targetBid })),
  );
  // Success is signalled by code === 'SUCCESS' (matching rule-evaluation.worker.ts). Note that
  // normalizeUpdateResponse folds the entity id into `campaignId` for every entity type, so a
  // keyword id can arrive under either key depending on whether Amazon returned a v3 wrapper
  // or a plain array — read both or every row looks unmatched.
  const idOf = (x: (typeof results)[number]) => String(x.keywordId ?? x.campaignId ?? '');
  const failed = results.filter(x => String(x.code ?? '').toUpperCase() !== 'SUCCESS');
  console.log(`  Amazon accepted ${results.length - failed.length}/${results.length}` +
    (failed.length ? ` — ${failed.length} failed` : ''));
  if (failed.length) console.log('  first failures:', JSON.stringify(failed.slice(0, 3)));

  const failedIds = new Set(failed.map(idOf));
  const applied = restore.filter(r => !failedIds.has(r.keywordId));

  const now = Math.floor(Date.now() / 1000);
  const today = new Date().toISOString().slice(0, 10);
  const hour = `${String(new Date().getUTCHours()).padStart(2, '0')}:00`;

  // Batched: the first version issued two round-trips per keyword (~11k queries for this
  // tenant), which against a remote RDS is ~18 minutes of pure network wait for a few seconds
  // of actual work. Chunking the UPDATE into one CASE statement and the audit rows into one
  // multi-row INSERT brings it to ~20 round-trips.
  const CHUNK = 500;
  let synced = 0;
  for (let i = 0; i < applied.length; i += CHUNK) {
    const batch = applied.slice(i, i + CHUNK);

    await pool.query(
      `UPDATE all_targeting_list
       SET keyword_bid = CASE keyword_id ${batch.map(() => 'WHEN ? THEN ?').join(' ')} END,
           updated_at = UNIX_TIMESTAMP()
       WHERE marketplace_id = ? AND keyword_id IN (${batch.map(() => '?').join(',')})`,
      [
        ...batch.flatMap(r => [r.keywordId, r.targetBid]),
        marketplaceId,
        ...batch.map(r => r.keywordId),
      ],
    );

    await pool.query(
      `INSERT INTO day_parting_history_logs
         (date, day_parting_id, campaign_id, campaign_name, ad_group_id, ad_group_name,
          keyword_id, keyword_text, match_type, old_bid, new_bid, remark,
          marketplace_id, time, status, created_at, updated_at)
       VALUES ${batch.map(() => '(?,?,?,?,?,?, ?,?,?,?,?,?, ?,?,?,?,?)').join(',')}`,
      batch.flatMap(r => [
        today, 0, r.campaignId, r.campaignName, r.adGroupId, r.adGroupName,
        r.keywordId, r.keywordText, r.matchType, r.currentBid, r.targetBid, AUDIT_REMARK,
        marketplaceId, hour, 1, now, now,
      ]),
    );

    synced += batch.length;
    // Written to stderr so progress still streams when stdout is piped through a pager or
    // `tail`, which buffers until the process exits.
    process.stderr.write(`  synced ${synced}/${applied.length}\n`);
  }
  console.log(`  all_targeting_list + audit log updated for ${applied.length} keywords`);
}

if (csvPath) {
  const header = 'keyword_id,campaign_id,campaign_name,ad_group_name,keyword_text,match_type,current_bid,target_bid\n';
  const esc = (s: string) => `"${s.replace(/"/g, '""')}"`;
  writeFileSync(csvPath, header + allRows.map(r =>
    [r.keywordId, r.campaignId, esc(r.campaignName), esc(r.adGroupName), esc(r.keywordText),
     r.matchType, r.currentBid.toFixed(2), r.targetBid.toFixed(2)].join(',')).join('\n') + '\n');
  console.log(`\nfull plan written to ${csvPath} (${allRows.length} rows)`);
}

console.log(`\n${APPLY ? 'RESTORED' : 'WOULD RESTORE'} ${grandTotal} keyword bids in total.`);
if (!APPLY) console.log('Nothing was written. Re-run with --apply to send these bids to Amazon.\n');

process.exit(0);
