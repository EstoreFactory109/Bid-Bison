/**
 * One-time ADV report backfill for a specific user + date.
 *
 * Bypasses the event pipeline entirely — submits all Amazon ADV report requests
 * directly, polls until each is ready, downloads, and saves to the tenant DB.
 *
 * Usage:
 *   pnpm backfill <userId> <YYYY-MM-DD>
 *   e.g.: pnpm backfill 187 2024-06-04
 *
 * If arguments are omitted the script prompts for them interactively.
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

// ─── All 15 ADV report types to attempt ──────────────────────────────────────

interface ReportSpec {
  label:        string;
  campaignType: string;
  recordType:   string;
  isSearchTerm?: true;
}

const REPORT_SPECS: ReportSpec[] = [
  { label: 'SP Campaigns',          campaignType: 'SPONSORED_PRODUCTS',   recordType: 'campaigns' },
  { label: 'SP Keywords',           campaignType: 'SPONSORED_PRODUCTS',   recordType: 'keywords' },
  { label: 'SP Search Term',        campaignType: 'SPONSORED_PRODUCTS',   recordType: 'search_term',       isSearchTerm: true },
  { label: 'SP Targets',            campaignType: 'SPONSORED_PRODUCTS',   recordType: 'targets' },
  { label: 'SP Product Ads',        campaignType: 'SPONSORED_PRODUCTS',   recordType: 'product_ads' },
  { label: 'SP Advertised ASINs',   campaignType: 'SPONSORED_PRODUCTS',   recordType: 'asins' },
  { label: 'SP Placement',          campaignType: 'SPONSORED_PRODUCTS',   recordType: 'campaignPlacement' },
  { label: 'SB Campaigns',          campaignType: 'SPONSORED_BRANDS',     recordType: 'campaigns' },
  { label: 'SB Keywords',           campaignType: 'SPONSORED_BRANDS',     recordType: 'keywords' },
  { label: 'SB Search Term',        campaignType: 'SPONSORED_BRANDS',     recordType: 'keywords',          isSearchTerm: true },
  { label: 'SB Advertised ASINs',   campaignType: 'SPONSORED_BRANDS',     recordType: 'asins' },
  { label: 'SBV Campaigns',         campaignType: 'sponsoredBrandsVideo', recordType: 'campaigns' },
  { label: 'SD Campaigns',          campaignType: 'SPONSORED_DISPLAY',    recordType: 'campaigns' },
  { label: 'SD Targets',            campaignType: 'SPONSORED_DISPLAY',    recordType: 'targets' },
  { label: 'SD Advertised ASINs',   campaignType: 'SPONSORED_DISPLAY',    recordType: 'asins' },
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

async function getAllAdvCreds(conn: mysql.Connection): Promise<MarketplaceCred[]> {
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
): Promise<void> {

  // Manual backfill: attempt all 15 report types regardless of all_campaign_list.
  // If a type is unsupported on this profile, Amazon returns a descriptive 400
  // which we catch and label ⊘ below — no false skips.
  const toSubmit: ReportSpec[] = [...REPORT_SPECS];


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

        const recordType = entry.spec.isSearchTerm ? 'search_term' : entry.spec.recordType;
        // Fresh connection per save — polling (up to 10 min) kills long-lived connections
        const saveConn = await connectUserDb(dbHost, dbUser, dbPass, dbName);
        try {
          const saved = await saveAdvData(
            saveConn,
            entry.spec.campaignType,
            recordType,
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

async function main() {
  console.log('\n════════════════════════════════════════════════════');
  console.log('  ADV BACKFILL — one-time date report downloader');
  console.log('════════════════════════════════════════════════════\n');

  // Resolve userId and date — from args or interactive prompt
  let rawUserId = process.argv[2] ?? '';
  let date      = process.argv[3] ?? '';

  if (!rawUserId) rawUserId = await ask('User ID         : ');
  if (!date)      date      = await ask('Date (YYYY-MM-DD): ');

  const userId = Number(rawUserId);
  if (!userId || isNaN(userId)) { console.error('Invalid user ID.'); process.exit(1); }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) { console.error('Date must be YYYY-MM-DD.'); process.exit(1); }

  console.log(`\n  User : ${userId}`);
  console.log(`  Date : ${date}\n`);

  // Resolve tenant DB name from master
  const dbName = await getUserDbName(userId);
  if (!dbName) { console.error(`User ${userId} not found.`); process.exit(1); }

  const host = process.env.DB_HOST     ?? '';
  const user = process.env.DB_USER     ?? '';
  const pass = process.env.DB_PASSWORD ?? '';

  // Short-lived connection just for fetching credentials — closed before polling starts
  const credsConn = await connectUserDb(host, user, pass, dbName);
  const marketplaces = await getAllAdvCreds(credsConn);
  await credsConn.end().catch(() => {});

  if (!marketplaces.length) {
    console.error('No Advertising-API credentials found for this user.');
    await closeMasterPool();
    process.exit(1);
  }

  const stats: Record<FinalResult, number> = { saved: 0, no_data: 0, skipped: 0, failed: 0 };

  try {
    for (const mc of marketplaces) {
      console.log(`\n▶ Marketplace: ${mc.marketplace || mc.marketplaceId}  (profile: ${mc.creds.profile_id})`);
      await processMarketplace(host, user, pass, dbName, mc, date, stats);
    }
  } finally {
    await closeMasterPool();
  }

  const total = stats.saved + stats.no_data + stats.skipped + stats.failed;
  console.log('\n════════════════════════════════════════════════════');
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
