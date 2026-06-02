/**
 * exportNoData.ts
 *
 * For a given user:
 *   1. Fetch all NO_DATA events from the tenant DB
 *   2. Pull the report_id from event_details + credentials from user_credentials
 *   3. Re-fetch the actual report from Amazon (SP API or ADV API)
 *   4. Save the raw data as JSON in /export/user_<id>/
 *
 * Usage:
 *   npx ts-node src/scripts/exportNoData.ts --userId 185
 *   npx ts-node src/scripts/exportNoData.ts --userId 185 --eventType "SP API Report"
 *   npx ts-node src/scripts/exportNoData.ts --userId 185 --limit 20
 */

import 'dotenv/config';
import mysql from 'mysql2/promise';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import { promisify } from 'util';
import axios from 'axios';
import * as aws4 from 'aws4';
import { STSClient, AssumeRoleCommand } from '@aws-sdk/client-sts';

const gunzip = promisify(zlib.gunzip);

// ─── CLI args ────────────────────────────────────────────────────────────────

function arg(flag: string): string | null {
  const i = process.argv.indexOf(flag);
  return i !== -1 && process.argv[i + 1] ? process.argv[i + 1] : null;
}

const USER_ID     = Number(arg('--userId'));
const FILTER_TYPE = arg('--eventType');
const LIMIT       = Number(arg('--limit') ?? 100);

if (!USER_ID || isNaN(USER_ID)) {
  console.error('Usage: npx ts-node src/scripts/exportNoData.ts --userId <id>');
  process.exit(1);
}

// ─── Export directory ─────────────────────────────────────────────────────────

const EXPORT_DIR = path.resolve(__dirname, '../../../../export', `user_${USER_ID}`);
fs.mkdirSync(EXPORT_DIR, { recursive: true });

// ─── Constants (must match constants.py exactly) ──────────────────────────────

const SP_CREDENTIALS  = 'SP-API';
const ADV_CREDENTIALS = 'Advertising-API';
const SP_REPORT       = 'SP API Report';
const ADV_REPORT      = 'Advertising Report';

// ─── Marketplace → region mapping ─────────────────────────────────────────────

const MK_REGION: Record<string, { spRegion: string; awsRegion: string }> = {
  ATVPDKIKX0DER: { spRegion: 'na', awsRegion: 'us-east-1' },
  A2EUQ1WTGCTBG2: { spRegion: 'na', awsRegion: 'us-east-1' },
  A1AM78C64UM0Y8: { spRegion: 'na', awsRegion: 'us-east-1' },
  A2Q3Y263D00KWC: { spRegion: 'na', awsRegion: 'us-east-1' },
  A1F83G8C2ARO7P: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1PA6795UKMFR9: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A13V1IB3VIYZZH: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  APJ6JRA9NG5V4:  { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1RKKUPIHCS9HS: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1805IZSGTT6HS: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A1C3SOZRARQ6R3: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A2NODRKZP88ZB9: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A33AVAJ2PDY3EV: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A2VIGQ35RCS4UG: { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A21TJRUUN4KGV:  { spRegion: 'eu', awsRegion: 'eu-west-1' },
  A19VAU5U5O7RUS: { spRegion: 'fe', awsRegion: 'us-west-2' },
  A1VC38T7YXB528: { spRegion: 'fe', awsRegion: 'us-west-2' },
  A39IBJ37TRP1C6: { spRegion: 'fe', awsRegion: 'us-west-2' },
};

const SP_HOST: Record<string, string> = {
  na: 'sellingpartnerapi-na.amazon.com',
  eu: 'sellingpartnerapi-eu.amazon.com',
  fe: 'sellingpartnerapi-fe.amazon.com',
};

const ADV_BASE: Record<string, string> = {
  NA: 'https://advertising-api.amazon.com',
  EU: 'https://advertising-api-eu.amazon.com',
  FE: 'https://advertising-api-fe.amazon.com',
};

// ─── LWA token cache ─────────────────────────────────────────────────────────

const lwaCache = new Map<string, { token: string; expiresAt: number }>();

async function getLwaToken(clientId: string, clientSecret: string, refreshToken: string): Promise<string> {
  const key    = `${clientId}:${refreshToken.slice(-16)}`;
  const cached = lwaCache.get(key);
  if (cached && cached.expiresAt - Date.now() > 5 * 60 * 1000) return cached.token;

  const resp = await axios.post<{ access_token: string; expires_in: number }>(
    'https://api.amazon.com/auth/o2/token',
    new URLSearchParams({ grant_type: 'refresh_token', refresh_token: refreshToken, client_id: clientId, client_secret: clientSecret }),
    { headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, timeout: 15000 },
  );

  lwaCache.set(key, { token: resp.data.access_token, expiresAt: Date.now() + resp.data.expires_in * 1000 });
  return resp.data.access_token;
}

// ─── STS temp-cred cache ──────────────────────────────────────────────────────

const stsCache = new Map<string, { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration: Date }>();

async function assumeRole(accessKey: string, secretKey: string, roleArn: string, awsRegion: string) {
  const cached = stsCache.get(roleArn);
  if (cached && cached.expiration.getTime() - Date.now() > 5 * 60 * 1000) return cached;

  const sts    = new STSClient({ region: awsRegion, credentials: { accessKeyId: accessKey, secretAccessKey: secretKey } });
  const result = await sts.send(new AssumeRoleCommand({ RoleArn: roleArn, RoleSessionName: 'bid-bison-export', DurationSeconds: 3600 }));

  const temp = {
    accessKeyId:     result.Credentials!.AccessKeyId!,
    secretAccessKey: result.Credentials!.SecretAccessKey!,
    sessionToken:    result.Credentials!.SessionToken!,
    expiration:      result.Credentials!.Expiration!,
  };
  stsCache.set(roleArn, temp);
  return temp;
}

// ─── SP API helpers ───────────────────────────────────────────────────────────

interface SpCreds { refresh_token: string; client_id: string; client_secret: string; secret_key: string; access_key: string; role_arn: string }

async function spGet<T>(path: string, marketplaceId: string, creds: SpCreds): Promise<T> {
  const region    = MK_REGION[marketplaceId] ?? MK_REGION['ATVPDKIKX0DER'];
  const host      = SP_HOST[region.spRegion];
  const lwaToken  = await getLwaToken(creds.client_id, creds.client_secret, creds.refresh_token);
  const tempCreds = await assumeRole(creds.access_key, creds.secret_key, creds.role_arn, region.awsRegion);

  const opts = aws4.sign(
    { host, method: 'GET', path, headers: { 'x-amz-access-token': lwaToken }, service: 'execute-api', region: region.awsRegion },
    { accessKeyId: tempCreds.accessKeyId, secretAccessKey: tempCreds.secretAccessKey, sessionToken: tempCreds.sessionToken },
  );

  const resp = await axios({ method: 'GET', url: `https://${host}${path}`, headers: opts.headers as Record<string, string>, timeout: 30000 });
  return resp.data as T;
}

async function fetchSpReport(creds: SpCreds, marketplaceId: string, reportId: string): Promise<Buffer | null> {
  const status = await spGet<{ processingStatus: string; reportDocumentId?: string }>(
    `/reports/2021-06-30/reports/${encodeURIComponent(reportId)}`,
    marketplaceId, creds,
  );

  if (status.processingStatus !== 'DONE' || !status.reportDocumentId) {
    return null;
  }

  const doc = await spGet<{ url: string; compressionAlgorithm?: string }>(
    `/reports/2021-06-30/documents/${encodeURIComponent(status.reportDocumentId)}`,
    marketplaceId, creds,
  );

  const raw = Buffer.from((await axios.get<Buffer>(doc.url, { responseType: 'arraybuffer', timeout: 120000 })).data);
  return doc.compressionAlgorithm === 'GZIP' ? gunzip(raw) as Promise<Buffer> : raw;
}

// ─── ADV API helpers ──────────────────────────────────────────────────────────

interface AdvCreds { refresh_token: string; client_id: string; client_secret: string; profile_id: string; region: string }

async function fetchAdvReport(creds: AdvCreds, reportId: string): Promise<Record<string, unknown>[] | null> {
  const base     = ADV_BASE[creds.region.toUpperCase()] ?? ADV_BASE.NA;
  const lwaToken = await getLwaToken(creds.client_id, creds.client_secret, creds.refresh_token);

  const headers = {
    'Amazon-Advertising-API-ClientId': creds.client_id,
    'Amazon-Advertising-API-Scope':    creds.profile_id,
    'Authorization':                   `Bearer ${lwaToken}`,
  };

  const status = await axios.get<{ status: string; location?: string; url?: string }>(
    `${base}/reporting/reports/${encodeURIComponent(reportId)}`,
    { headers, timeout: 30000 },
  );

  if (status.data.status !== 'COMPLETED') return null;

  const downloadUrl = status.data.location ?? status.data.url;
  if (!downloadUrl) return null;

  const raw          = Buffer.from((await axios.get<Buffer>(downloadUrl, { responseType: 'arraybuffer', timeout: 120000 })).data);
  const decompressed = await (gunzip(raw) as Promise<Buffer>);
  return JSON.parse(decompressed.toString('utf8')) as Record<string, unknown>[];
}

// ─── TSV → JSON ───────────────────────────────────────────────────────────────

function parseTsv(content: string): Record<string, string>[] {
  const lines   = content.split('\n').filter(l => l.trim());
  if (lines.length < 2) return [];
  const headers = lines[0].split('\t').map(h => h.trim().replace(/-/g, '_').toLowerCase());
  return lines.slice(1).map(line => {
    const vals = line.split('\t');
    return Object.fromEntries(headers.map((h, i) => [h, (vals[i] ?? '').trim()]));
  });
}

// ─── DB connection ────────────────────────────────────────────────────────────

async function getDb(database: string): Promise<mysql.Connection> {
  return mysql.createConnection({
    host:     process.env.DB_HOST     || '127.0.0.1',
    port:     Number(process.env.DB_PORT || 3306),
    user:     process.env.DB_USER     || '',
    password: process.env.DB_PASSWORD || '',
    database,
  });
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  console.log(`\n=== NO_DATA Report Fetcher — User ${USER_ID} ===\n`);

  // 1. Get user's DB name from master DB
  const master = await getDb(process.env.DB_NAME || 'esf');
  const [userRows] = await master.execute<mysql.RowDataPacket[]>(
    'SELECT id, db_name FROM users WHERE id = ? LIMIT 1', [USER_ID],
  );
  await master.end();

  if (!userRows.length) {
    console.error(`User ${USER_ID} not found.`);
    process.exit(1);
  }

  const dbName = userRows[0].db_name as string;
  console.log(`Tenant DB: ${dbName}`);

  // 2. Connect to tenant DB
  const conn = await getDb(dbName);

  // 3. Fetch NO_DATA events
  // LIMIT must be inlined — mysql2 prepared statements don't support LIMIT ?
  const safeLimit   = Math.max(1, Math.floor(LIMIT));
  const typeClause  = FILTER_TYPE ? 'AND event_type = ?' : '';
  const queryParams: string[] = FILTER_TYPE ? [FILTER_TYPE] : [];

  const [events] = await conn.query<mysql.RowDataPacket[]>(`
    SELECT id, DATE_FORMAT(event_date, '%Y-%m-%d') AS event_date,
           event_name, event_type, event_details,
           marketplace, marketplace_id, retry_count, note
    FROM system_event_processes
    WHERE event_status = 'NO_DATA'
      ${typeClause}
    ORDER BY event_type ASC, event_date DESC
    LIMIT ${safeLimit}
  `, queryParams);

  if (!events.length) {
    console.log('No NO_DATA events found.');
    await conn.end();
    process.exit(0);
  }

  console.log(`Found ${events.length} NO_DATA events.\n`);

  // 4. Process each event
  const results = { fetched: 0, empty: 0, expired: 0, error: 0 };

  for (const event of events) {
    const details: Record<string, unknown> = (() => {
      try { return JSON.parse(event.event_details as string); } catch { return {}; }
    })();

    const reportId = (details.report_id ?? details.reportId) as string | undefined;
    if (!reportId) {
      console.log(`  [SKIP] Event ${event.id} — no report_id in event_details`);
      results.error++;
      continue;
    }

    const eventType     = event.event_type as string;
    const marketplaceId = event.marketplace_id as string;
    const eventDate     = event.event_date as string;

    const credType  = eventType === SP_REPORT ? SP_CREDENTIALS : ADV_CREDENTIALS;
    const [credRows] = await conn.execute<mysql.RowDataPacket[]>(
      'SELECT credential_details FROM user_credentials WHERE credential_type = ? AND marketplace_id = ? LIMIT 1',
      [credType, marketplaceId],
    );

    if (!credRows.length) {
      console.log(`  [SKIP] Event ${event.id} — credentials not found (${credType} / ${marketplaceId})`);
      results.error++;
      continue;
    }

    const creds = JSON.parse(credRows[0].credential_details as string);
    process.stdout.write(`  [${event.id}] ${eventType} | ${eventDate} | ${marketplaceId} | report_id: ${reportId} → `);

    try {
      let data: Record<string, unknown>[] | null = null;

      if (eventType === SP_REPORT) {
        const reportName = (details.report_name as string ?? '').toLowerCase();
        const raw        = await fetchSpReport(creds as SpCreds, marketplaceId, reportId);

        if (!raw) {
          console.log('expired/not found');
          results.expired++;
          continue;
        }

        if (reportName === 'get_sales_and_traffic_report') {
          data = [JSON.parse(raw.toString('utf8'))];
        } else {
          const rows = parseTsv(raw.toString('utf8'));
          data = rows as Record<string, string>[];
        }

      } else if (eventType === ADV_REPORT) {
        data = await fetchAdvReport(creds as AdvCreds, reportId);
        if (!data) {
          console.log('expired/not found');
          results.expired++;
          continue;
        }
      }

      if (!data || data.length === 0) {
        console.log('empty (confirmed NO_DATA)');
        results.empty++;

        // Still write the file so you know it's truly empty
        const emptyOut = {
          user_id:        USER_ID,
          event_id:       event.id,
          event_type:     eventType,
          event_date:     eventDate,
          marketplace_id: marketplaceId,
          report_id:      reportId,
          report_name:    details.report_name ?? details.campaign_type,
          record_type:    details.record_type ?? null,
          fetched_at:     new Date().toISOString(),
          row_count:      0,
          data:           [],
        };
        const emptyFile = path.join(EXPORT_DIR, `event_${event.id}_EMPTY.json`);
        fs.writeFileSync(emptyFile, JSON.stringify(emptyOut, null, 2), 'utf8');
        continue;
      }

      // Write populated JSON file
      const output = {
        user_id:        USER_ID,
        event_id:       event.id,
        event_type:     eventType,
        event_date:     eventDate,
        marketplace_id: marketplaceId,
        report_id:      reportId,
        report_name:    details.report_name ?? details.campaign_type,
        record_type:    details.record_type ?? null,
        fetched_at:     new Date().toISOString(),
        row_count:      data.length,
        data,
      };

      const safeType = eventType.replace(/[^a-zA-Z0-9]/g, '_');
      const fileName = `event_${event.id}_${safeType}_${eventDate}.json`;
      const filePath = path.join(EXPORT_DIR, fileName);
      fs.writeFileSync(filePath, JSON.stringify(output, null, 2), 'utf8');

      console.log(`${data.length} rows → ${fileName}`);
      results.fetched++;

    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.log(`ERROR: ${msg}`);
      results.error++;
    }

    // Respect Amazon rate limits between calls
    await new Promise(r => setTimeout(r, 500));
  }

  await conn.end();

  // 5. Summary
  console.log(`\n${'─'.repeat(55)}`);
  console.log(`User ${USER_ID} | Tenant DB: ${dbName}`);
  console.log(`Export dir: ${EXPORT_DIR}`);
  console.log(`─`.repeat(55));
  console.log(`  Fetched with data : ${results.fetched}`);
  console.log(`  Confirmed empty   : ${results.empty}`);
  console.log(`  Expired/not found : ${results.expired}`);
  console.log(`  Errors / skipped  : ${results.error}`);
  console.log(`  Total processed   : ${events.length}`);
  console.log(`${'─'.repeat(55)}\n`);
}

main().catch(err => {
  console.error('\nFatal:', err);
  process.exit(1);
});
