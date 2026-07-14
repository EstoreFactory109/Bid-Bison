/**
 * One-time ADV report backfill for a specific user + date (or date range).
 *
 * Bypasses the event pipeline entirely — submits all Amazon ADV report requests
 * directly, polls until each is ready, downloads, and saves to the tenant DB.
 *
 * Usage:
 *   pnpm backfill <userId> <start_date> [end_date] [profile_id] [types]
 *
 * Arguments:
 *   userId      — required
 *   start_date  — required (YYYY-MM-DD)
 *   end_date    — optional, defaults to start_date
 *   profile_id  — optional, defaults to all profiles (use "" to skip)
 *   types       — optional, comma-separated ad type prefixes to filter
 *                 e.g. "ST", "SD", "SP", "SB", "ST,SD"
 *                 matches report labels by prefix (case-insensitive)
 *                 omit or use "ALL" to run all 19 report types
 *
 * Examples:
 *   pnpm backfill 187 2024-06-04                                        # all types, all profiles
 *   pnpm backfill 187 2024-06-01 2024-06-07                             # all types, all profiles
 *   pnpm backfill 187 2024-06-01 2024-06-07 3502988706418498            # all types, one profile
 *   pnpm backfill 187 2024-06-01 2024-06-07 3502988706418498 ST         # ST only
 *   pnpm backfill 187 2024-06-01 2024-06-07 3502988706418498 ST,SD      # ST + SD only
 *   pnpm backfill 187 2024-06-01 2024-06-07 "" ST                       # ST only, all profiles
 *
 * If arguments are omitted the script prompts for them interactively.
 * Date range is capped at 90 days.
 */
import 'dotenv/config';
import { EventEmitter } from 'events';
EventEmitter.defaultMaxListeners = 50;
import mysql from 'mysql2/promise';
import readline from 'readline';
import { getMasterPool, closeMasterPool } from '../db/masterDb';
import { connectUserDb } from '../db/userDb';
import {
  buildAdvReportBody,
  createAdvReport,
  getAdvReportStatus,
  downloadAdvReport,
} from '../api/advApi';
import { saveAdvData } from '../savers/advSaver';
import { sleep } from '../utils/retry';
import { ADV_CREDENTIALS, type AdvCredentials } from '../types';

// ─── All 19 ADV report types to attempt ──────────────────────────────────────

interface ReportSpec {
  label:        string;
  campaignType: string;
  recordType:   string;
}

const REPORT_SPECS: ReportSpec[] = [
  // Sponsored Products (7)
  { label: 'SP Campaigns',          campaignType: 'SPONSORED_PRODUCTS',   recordType: 'campaigns' },
  { label: 'SP Keywords',           campaignType: 'SPONSORED_PRODUCTS',   recordType: 'keywords' },
  { label: 'SP Search Term',        campaignType: 'SPONSORED_PRODUCTS',   recordType: 'search_term' },
  { label: 'SP Targets',            campaignType: 'SPONSORED_PRODUCTS',   recordType: 'targets' },
  { label: 'SP Product Ads',        campaignType: 'SPONSORED_PRODUCTS',   recordType: 'product_ads' },
  { label: 'SP Advertised ASINs',   campaignType: 'SPONSORED_PRODUCTS',   recordType: 'asins' },
  { label: 'SP Placement',          campaignType: 'SPONSORED_PRODUCTS',   recordType: 'campaignPlacement' },
  // Sponsored Brands (4) + SBV (1)
  { label: 'SB Campaigns',          campaignType: 'SPONSORED_BRANDS',     recordType: 'campaigns' },
  { label: 'SB Keywords',           campaignType: 'SPONSORED_BRANDS',     recordType: 'keywords' },
  { label: 'SB Search Term',        campaignType: 'SPONSORED_BRANDS',     recordType: 'search_term' },
  { label: 'SB Advertised ASINs',   campaignType: 'SPONSORED_BRANDS',     recordType: 'asins' },
  { label: 'SBV Campaigns',         campaignType: 'sponsoredBrandsVideo', recordType: 'campaigns' },
  // Sponsored Display (5)
  { label: 'SD Campaigns',          campaignType: 'SPONSORED_DISPLAY',    recordType: 'campaigns' },
  { label: 'SD Ad Group',           campaignType: 'SPONSORED_DISPLAY',    recordType: 'sdAdGroup' },
  { label: 'SD Targets',            campaignType: 'SPONSORED_DISPLAY',    recordType: 'targets' },
  { label: 'SD Advertised ASINs',   campaignType: 'SPONSORED_DISPLAY',    recordType: 'asins' },
  { label: 'SD Purchased Product',  campaignType: 'SPONSORED_DISPLAY',    recordType: 'sdPurchasedProduct' },
  // Sponsored TV (2)
  { label: 'ST Campaigns',          campaignType: 'SPONSORED_TV',         recordType: 'campaigns' },
  { label: 'ST Targets',            campaignType: 'SPONSORED_TV',         recordType: 'targets' },
];

const POLL_INTERVAL_MS = 30_000; // 30 s between poll rounds
const MAX_POLL_ROUNDS  = 20;     // 10 min max total wait per marketplace

// ─── DB helpers ───────────────────────────────────────────────────────────────

async function getUserDbName(userId: number): Promise<string | null> {
  const pool = getMasterPool();
  const [rows] = await pool.execute<mysql.RowDataPacket[]>(
    'SELECT db_name FROM users WHERE id = ?',
    [userId],
  );
  return rows.length ? String((rows[0] as mysql.RowDataPacket)['db_name']) : null;
}

interface MarketplaceCred {
  marketplaceId: string;
  marketplace:   string;
  creds:         AdvCredentials;
}

async function getAllAdvCreds(
  conn: mysql.Connection,
  profileIdFilter?: string,
): Promise<MarketplaceCred[]> {
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT id, marketplace_id, marketplace, credential_details
     FROM user_credentials
     WHERE credential_type = ?
     ORDER BY id ASC`,
    [ADV_CREDENTIALS],
  );

  const result: MarketplaceCred[] = [];
  for (const row of rows as mysql.RowDataPacket[]) {
    try {
      const d = JSON.parse(String(row['credential_details'] ?? '{}'));
      if (!d.refresh_token || !d.client_id || !d.profile_id) continue;
      // Skip if caller requested a specific profile and this isn't it
      if (profileIdFilter && String(d.profile_id) !== String(profileIdFilter)) continue;
      result.push({
        marketplaceId: String(row['marketplace_id'] ?? ''),
        marketplace:   String(row['marketplace']    ?? ''),
        creds: {
          id:            Number(row['id']),
          refresh_token: d.refresh_token,
          client_id:     d.client_id,
          client_secret: d.client_secret ?? '',
          profile_id:    d.profile_id,
          access_token:  d.access_token  ?? '',
          region:        d.region        ?? 'NA',
        },
      });
    } catch { /* skip malformed */ }
  }
  return result;
}

/**
 * After saving (or confirming no_data), mark any existing PENDING / FAILED /
 * IN_PROGRESS system_event_processes rows for this report type + date as DONE
 * or NO_DATA so the pipeline doesn't re-download the same date unnecessarily.
 */
async function markEventsSettled(
  conn:         mysql.Connection,
  marketplaceId: string,
  date:          string,
  eventName:     string,
  status:        'DONE' | 'NO_DATA',
): Promise<void> {
  await conn.execute(
    `UPDATE system_event_processes
     SET    event_status = ?,
            updated_at   = UNIX_TIMESTAMP()
     WHERE  event_type    = 'Advertising Report'
       AND  marketplace_id = ?
       AND  event_name     = ?
       AND  DATE_FORMAT(event_date, '%Y-%m-%d') = ?
       AND  event_status IN ('PENDING','IN_PROGRESS','FAILED')`,
    [status, marketplaceId, eventName, date],
  );
}


// ─── Submit + poll + save for one marketplace ─────────────────────────────────

interface SubmitResult {
  spec:     ReportSpec;
  reportId: string;
}

type FinalResult = 'saved' | 'no_data' | 'skipped' | 'failed';

async function processMarketplace(
  dbHost:  string,
  dbUser:  string,
  dbPass:  string,
  dbName:  string,
  mc:      MarketplaceCred,
  date:    string,
  stats:   Record<FinalResult, number>,
  specs:   ReportSpec[],
): Promise<void> {

  // Manual backfill: attempt the given report specs regardless of all_campaign_list.
  // If a type is unsupported on this profile, Amazon returns a descriptive 400
  // which we catch and label ⊘ below — no false skips.
  const toSubmit: ReportSpec[] = [...specs];


  // ── Phase 1: submit all reports ───────────────────────────────────────────

  console.log(`\n   Submitting ${toSubmit.length} report requests...`);
  const submitted: SubmitResult[] = [];

  for (const spec of toSubmit) {
    const body = buildAdvReportBody(spec.campaignType, spec.recordType, date, date);
    if (!body) {
      console.log(`   ✗  ${spec.label} — no report config`);
      stats.failed++;
      continue;
    }

    try {
      const reportId = await createAdvReport(mc.creds, body);
      submitted.push({ spec, reportId });
      console.log(`   ⏳  ${spec.label} — submitted`);
      await sleep(1_200); // ~0.8 req/s — stays under ADV API burst limit
    } catch (err) {
      const httpStatus = (err as { response?: { status?: number } })?.response?.status;
      const rawBody    = JSON.stringify((err as { response?: { data?: unknown } })?.response?.data ?? {});
      const errBody    = rawBody.toLowerCase();

      // 425 = duplicate request — Amazon already has an identical pending report.
      // The response detail contains the existing reportId — reuse it for polling.
      if (httpStatus === 425) {
        const detail = String((err as { response?: { data?: { detail?: unknown } } })?.response?.data?.detail ?? '');
        const match  = detail.match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i);
        if (match) {
          submitted.push({ spec, reportId: match[0] });
          console.log(`   ♻  ${spec.label} — duplicate, reusing existing report`);
        } else {
          console.log(`   ✗  ${spec.label} — duplicate but no reportId in response: ${rawBody.substring(0, 150)}`);
          stats.failed++;
        }
        await sleep(1_000);
        continue;
      }

      // 429 = throttled — wait 65 s then retry once
      if (httpStatus === 429) {
        console.log(`   ⚠  ${spec.label} — throttled, waiting 65s...`);
        await sleep(65_000);
        try {
          const retryId = await createAdvReport(mc.creds, body!);
          submitted.push({ spec, reportId: retryId });
          console.log(`   ⏳  ${spec.label} — submitted (after throttle retry)`);
        } catch {
          console.log(`   ✗  ${spec.label} — still failing after throttle retry`);
          stats.failed++;
        }
        await sleep(1_500);
        continue;
      }

      // "Ad type not supported on this profile"
      if (
        errBody.includes('does not have access to adproduct') ||
        errBody.includes('adproduct is not available')        ||
        errBody.includes('adproduct not available')           ||
        errBody.includes('not enabled for this profile')      ||
        (errBody.includes('adproduct') && errBody.includes('not enabled'))
      ) {
        console.log(`   ⊘  ${spec.label} — ad type not supported on this profile`);
        stats.skipped++;
      } else {
        console.log(`   ✗  ${spec.label} — HTTP ${httpStatus ?? '?'}: ${rawBody.substring(0, 200)}`);
        stats.failed++;
      }
      await sleep(500);
    }
  }

  if (!submitted.length) return;

  // ── Phase 2: poll all submitted reports until each completes ──────────────

  console.log(`\n   Polling ${submitted.length} reports (max ${MAX_POLL_ROUNDS * POLL_INTERVAL_MS / 1000 / 60} min)...`);

  const pending = new Map<string, { spec: ReportSpec; polls: number }>(
    submitted.map(s => [s.reportId, { spec: s.spec, polls: 0 }]),
  );

  while (pending.size > 0) {
    await sleep(POLL_INTERVAL_MS);

    for (const [reportId, entry] of [...pending.entries()]) {
      let statusResp: Awaited<ReturnType<typeof getAdvReportStatus>>;
      try {
        statusResp = await getAdvReportStatus(mc.creds, reportId);
      } catch {
        entry.polls++;
        continue; // transient poll error — retry next round
      }

      if (statusResp.status === 'PENDING' || statusResp.status === 'PROCESSING') {
        entry.polls++;
        if (entry.polls >= MAX_POLL_ROUNDS) {
          console.log(`   ✗  ${entry.spec.label} — timed out after ${MAX_POLL_ROUNDS} polls`);
          stats.failed++;
          pending.delete(reportId);
        }
        continue;
      }

      if (statusResp.status === 'FAILED') {
        console.log(`   ✗  ${entry.spec.label} — Amazon report generation failed`);
        stats.failed++;
        pending.delete(reportId);
        continue;
      }

      if (statusResp.status === 'COMPLETED') {
        pending.delete(reportId);

        const downloadUrl = statusResp.location ?? statusResp.url;
        if (!downloadUrl) {
          console.log(`   ✗  ${entry.spec.label} — completed but no download URL`);
          stats.failed++;
          continue;
        }

        let data: Record<string, unknown>[];
        try {
          data = await downloadAdvReport(downloadUrl);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`   ✗  ${entry.spec.label} — download error: ${msg.substring(0, 120)}`);
          stats.failed++;
          continue;
        }

        if (!data.length) {
          console.log(`   ○  ${entry.spec.label} — no data for this date`);
          // Fresh connection — polling can exceed MySQL wait_timeout
          const noDataConn = await connectUserDb(dbHost, dbUser, dbPass, dbName);
          try {
            await markEventsSettled(noDataConn, mc.marketplaceId, date, entry.spec.label, 'NO_DATA');
          } finally {
            await noDataConn.end().catch(() => {});
          }
          stats.no_data++;
          continue;
        }

        // Fresh connection per save — polling (up to 10 min) kills long-lived connections
        const saveConn = await connectUserDb(dbHost, dbUser, dbPass, dbName);
        try {
          const saved = await saveAdvData(
            saveConn,
            entry.spec.campaignType,
            entry.spec.recordType,
            data,
            0,                // system_event_process_id = 0 for manual backfills
            mc.marketplace,
            mc.marketplaceId,
            mc.creds.profile_id,
          );

          if (saved) {
            console.log(`   ✅  ${entry.spec.label} — ${data.length} rows saved`);
            await markEventsSettled(saveConn, mc.marketplaceId, date, entry.spec.label, 'DONE');
            stats.saved++;
          } else {
            console.log(`   ✗  ${entry.spec.label} — save returned false`);
            stats.failed++;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          console.log(`   ✗  ${entry.spec.label} — save error: ${msg.substring(0, 120)}`);
          stats.failed++;
        } finally {
          await saveConn.end().catch(() => {});
        }
      }
    }

    if (pending.size > 0) {
      console.log(`   ... ${pending.size} still processing, waiting ${POLL_INTERVAL_MS / 1000}s`);
    }
  }
}

// ─── Interactive prompt helper ────────────────────────────────────────────────

async function ask(question: string): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  return new Promise(resolve => rl.question(question, ans => { rl.close(); resolve(ans.trim()); }));
}

// ─── Entry point ─────────────────────────────────────────────────────────────

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Returns every YYYY-MM-DD from start through end inclusive, capped at 90. */
function buildDateRange(start: string, end: string): string[] {
  const dates: string[] = [];
  const cur = new Date(start);
  const last = new Date(end);
  while (cur <= last && dates.length < 90) {
    dates.push(cur.toISOString().slice(0, 10));
    cur.setDate(cur.getDate() + 1);
  }
  return dates;
}

async function main() {
  console.log('\n════════════════════════════════════════════════════');
  console.log('  ADV BACKFILL — date range report downloader');
  console.log('════════════════════════════════════════════════════\n');

  // ── Resolve args or prompt interactively ──────────────────────────────────
  let rawUserId   = process.argv[2] ?? '';
  let startDate   = process.argv[3] ?? '';
  let endDate     = process.argv[4] ?? '';   // optional — defaults to startDate
  let profileId   = process.argv[5] ?? '';   // optional — empty = all profiles
  let typesArg    = process.argv[6] ?? '';   // optional — e.g. "ST" or "ST,SD"

  if (!rawUserId) rawUserId = await ask('User ID               : ');
  if (!startDate) startDate = await ask('Start date (YYYY-MM-DD): ');
  if (!endDate) {
    const ans = await ask(`End date   (YYYY-MM-DD, Enter = ${startDate}): `);
    endDate = ans || startDate;
  }
  if (!profileId) {
    const ans = await ask('Profile ID (Enter = all profiles): ');
    profileId = ans;
  }
  if (!typesArg) {
    const ans = await ask('Types filter (e.g. ST,SD — Enter = all): ');
    typesArg = ans;
  }

  // ── Validate ──────────────────────────────────────────────────────────────
  const userId = Number(rawUserId);
  if (!userId || isNaN(userId)) { console.error('Invalid user ID.'); process.exit(1); }
  if (!DATE_RE.test(startDate)) { console.error('Start date must be YYYY-MM-DD.'); process.exit(1); }
  if (!DATE_RE.test(endDate))   { console.error('End date must be YYYY-MM-DD.');   process.exit(1); }
  if (new Date(startDate) > new Date(endDate)) {
    console.error('Start date must be ≤ end date.');
    process.exit(1);
  }

  const dates = buildDateRange(startDate, endDate);

  // ── Build types filter ────────────────────────────────────────────────────
  const typePrefixes = typesArg
    .split(',')
    .map(t => t.trim().toUpperCase())
    .filter(t => t.length > 0 && t !== 'ALL');

  const activeSpecs = typePrefixes.length > 0
    ? REPORT_SPECS.filter(s => typePrefixes.some(p => s.label.toUpperCase().startsWith(p)))
    : REPORT_SPECS;

  if (activeSpecs.length === 0) {
    console.error(`No report specs matched types filter: "${typesArg}"`);
    process.exit(1);
  }

  console.log(`\n  User      : ${userId}`);
  if (startDate === endDate) {
    console.log(`  Date      : ${startDate}`);
  } else {
    console.log(`  Dates     : ${startDate} → ${endDate}  (${dates.length} day${dates.length > 1 ? 's' : ''})`);
  }
  if (profileId) console.log(`  Profile   : ${profileId}`);
  else           console.log(`  Profile   : all`);
  if (typePrefixes.length > 0) {
    console.log(`  Types     : ${typePrefixes.join(', ')}  (${activeSpecs.length} of ${REPORT_SPECS.length} report types)`);
    activeSpecs.forEach(s => console.log(`              • ${s.label}`));
  } else {
    console.log(`  Types     : all (${REPORT_SPECS.length} report types)`);
  }
  console.log();

  // ── Resolve tenant DB name ────────────────────────────────────────────────
  const dbName = await getUserDbName(userId);
  if (!dbName) { console.error(`User ${userId} not found.`); process.exit(1); }

  const host = process.env.DB_HOST     ?? '';
  const user = process.env.DB_USER     ?? '';
  const pass = process.env.DB_PASSWORD ?? '';

  // Short-lived connection just for fetching credentials
  const credsConn = await connectUserDb(host, user, pass, dbName);
  const marketplaces = await getAllAdvCreds(credsConn, profileId || undefined);
  await credsConn.end().catch(() => {});

  if (!marketplaces.length) {
    const msg = profileId
      ? `No Advertising-API credential found for profile_id=${profileId}.`
      : 'No Advertising-API credentials found for this user.';
    console.error(msg);
    await closeMasterPool();
    process.exit(1);
  }

  console.log(`  Profiles  : ${marketplaces.map(m => `${m.marketplace || m.marketplaceId} (${m.creds.profile_id})`).join(', ')}\n`);

  const stats: Record<FinalResult, number> = { saved: 0, no_data: 0, skipped: 0, failed: 0 };

  try {
    for (const date of dates) {
      if (dates.length > 1) {
        console.log(`\n${'─'.repeat(52)}`);
        console.log(`  Date: ${date}`);
        console.log('─'.repeat(52));
      }
      for (const mc of marketplaces) {
        console.log(`\n▶ ${mc.marketplace || mc.marketplaceId}  (profile: ${mc.creds.profile_id})`);
        await processMarketplace(host, user, pass, dbName, mc, date, stats, activeSpecs);
      }
    }
  } finally {
    await closeMasterPool();
  }

  const total = stats.saved + stats.no_data + stats.skipped + stats.failed;
  console.log('\n════════════════════════════════════════════════════');
  if (dates.length > 1) console.log(`  Days    : ${dates.length}  (${startDate} → ${endDate})`);
  console.log(`  Total   : ${total}`);
  console.log(`  ✅ Saved   : ${stats.saved}`);
  console.log(`  ○  No data : ${stats.no_data}`);
  console.log(`  ⊘  Skipped : ${stats.skipped}`);
  console.log(`  ✗  Failed  : ${stats.failed}`);
  console.log('════════════════════════════════════════════════════\n');

  process.exit(0);
}

main().catch(err => {
  console.error('Fatal:', err instanceof Error ? err.message : err);
  process.exit(1);
});
