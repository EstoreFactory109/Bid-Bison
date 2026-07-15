import 'dotenv/config';
import mysql from 'mysql2/promise';
import { AdvCredentials } from '../types';
import { buildAdvReportBody, createAdvReport, getAdvReportStatus, downloadAdvReport } from '../api/advApi';
import { sleep } from '../utils/retry';

async function main() {
  const conn = await mysql.createConnection({
    host:     process.env.DB_HOST!,
    user:     process.env.DB_USER!,
    password: process.env.DB_PASSWORD!,
    database: 'esf_db_bea6fca4d7_aaron_j_smith',
  });
  const [rows] = await conn.execute<mysql.RowDataPacket[]>(
    `SELECT credential_details FROM user_credentials
     WHERE credential_type = 'Advertising-API' AND profile_id = '1144511523380501' LIMIT 1`,
  );
  await conn.end();

  const d = JSON.parse(String(rows[0]!['credential_details']));
  const creds: AdvCredentials = {
    id: 0, refresh_token: d.refresh_token, client_id: d.client_id,
    client_secret: d.client_secret ?? '', profile_id: d.profile_id,
    access_token: d.access_token ?? '', region: d.region ?? 'NA',
  };

  const today = new Date().toISOString().slice(0, 10);

  for (const spec of [
    { label: 'ST Campaigns', campaignType: 'SPONSORED_TV', recordType: 'campaigns' },
    { label: 'ST Targets',   campaignType: 'SPONSORED_TV', recordType: 'targets' },
  ]) {
    console.log(`\nSubmitting ${spec.label} for ${today}...`);
    const body = buildAdvReportBody(spec.campaignType, spec.recordType, today, today)!;
    const reportId = await createAdvReport(creds, body).catch((e: unknown) => {
      const err = e as { response?: { status?: number; data?: unknown } };
      // 425 = duplicate — extract existing reportId
      if (err.response?.status === 425) {
        const detail = String((err.response.data as { detail?: string })?.detail ?? '');
        const m = detail.match(/[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}/i);
        if (m) { console.log('  duplicate — reusing', m[0]); return m[0]; }
      }
      console.log('  submit error:', err.response?.status, JSON.stringify(err.response?.data));
      return null;
    });
    if (!reportId) continue;

    // Poll indefinitely until Amazon returns COMPLETED, FAILED, or CANCELLED
    let i = 0;
    while (true) {
      await sleep(30_000);
      i++;
      const status = await getAdvReportStatus(creds, reportId);
      console.log(`  poll ${i} [${new Date().toISOString()}]: ${status.status}`);
      if (status.status === 'COMPLETED') {
        const url = status.location ?? status.url;
        const data = await downloadAdvReport(url!);
        console.log(`  ✅ ${spec.label}: ${data.length} rows`);
        if (data.length > 0) console.log('  Sample:', JSON.stringify(data[0], null, 2));
        break;
      }
      if (status.status === 'FAILED' || (status.status as string) === 'CANCELLED') {
        console.log(`  ❌ ${spec.label}: Amazon returned ${status.status}`);
        break;
      }
    }
  }
}

main().catch(console.error);
