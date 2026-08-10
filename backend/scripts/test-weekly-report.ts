/**
 * Test script — sends the weekly report email (with PDF) to selected users.
 *
 * Usage:
 *   npx tsx scripts/test-weekly-report.ts <userId1> [userId2] ...
 *
 * Example:
 *   npx tsx scripts/test-weekly-report.ts 1 5
 */
import 'dotenv/config';
import { db } from '../src/config/db.js';
import { users } from '../src/db/schema.js';
import { eq } from 'drizzle-orm';
import { getTenantPool } from '../src/lib/tenant-db.js';
import {
  fetchWeeklyReportData,
  generateWeeklyReportPdf,
  generateWeeklyAnalysis,
} from '../src/services/weekly-report-pdf.service.js';
import { sendWeeklyReportEmail } from '../src/services/mail.service.js';
import type { RowDataPacket } from 'mysql2/promise';

const TEST_USER_IDS = process.argv.slice(2).map(Number).filter(n => n > 0);

if (TEST_USER_IDS.length === 0) {
  console.error('Usage: npx tsx scripts/test-weekly-report.ts <userId1> [userId2] ...');
  console.error('Example: npx tsx scripts/test-weekly-report.ts 1');
  process.exit(1);
}

console.log(`\n📬 Weekly report test — users: [${TEST_USER_IDS.join(', ')}]\n`);

async function getAllMarketplaces(dbName: string): Promise<string[]> {
  try {
    const pool = getTenantPool(dbName);
    const [rows] = await pool.query<RowDataPacket[]>(
      `SELECT DISTINCT marketplace_id FROM user_credentials WHERE status = 1 AND marketplace_id IS NOT NULL`,
    );
    return (rows as RowDataPacket[]).map(r => r['marketplace_id'] as string).filter(Boolean);
  } catch {
    return [];
  }
}

for (const userId of TEST_USER_IDS) {
  console.log(`── User ${userId} ─────────────────────────────────`);

  // Fetch user from master DB
  const [user] = await db.select().from(users).where(eq(users.id, userId)).limit(1).catch(() => []);
  if (!user) {
    console.error(`  ✗ User ${userId} not found — skipping`);
    continue;
  }
  if (!user.email || !user.db_name) {
    console.error(`  ✗ User ${userId} missing email or db_name — skipping`);
    continue;
  }

  console.log(`  Name:     ${user.name ?? '(none)'}`);
  console.log(`  Email:    ${user.email}`);
  console.log(`  DB:       ${user.db_name}`);

  // Get all active marketplaces
  const marketplaceIds = await getAllMarketplaces(user.db_name);
  if (marketplaceIds.length === 0) {
    console.error(`  ✗ No active marketplaces found — skipping`);
    continue;
  }
  console.log(`  Markets:  ${marketplaceIds.join(', ')} (${marketplaceIds.length} total)`);

  const pool = getTenantPool(user.db_name);

  for (const marketplaceId of marketplaceIds) {
    console.log(`\n  ┌─ Marketplace: ${marketplaceId}`);

    // Fetch report data
    const data = await fetchWeeklyReportData(pool, marketplaceId).catch(err => {
      console.error(`  │  ✗ Data fetch failed: ${String(err)}`);
      return null;
    });
    if (!data) continue;

    console.log(`  │  Overall sales:  ${data.currencySymbol}${data.overall.orderedProductSales.toFixed(2)}`);
    console.log(`  │  Ad cost:        ${data.currencySymbol}${data.advertising.cost.toFixed(2)}`);
    console.log(`  │  History rows:   combined=${data.combinedHistory.length}, advertising=${data.advertisingHistory.length}`);

    // Generate PDF
    const pdfBuffer = await generateWeeklyReportPdf(data, user.name ?? 'Seller').catch(err => {
      console.error(`  │  ✗ PDF generation failed: ${String(err)}`);
      return null;
    });
    if (!pdfBuffer) continue;
    console.log(`  │  PDF size: ${(pdfBuffer.length / 1024).toFixed(1)} KB`);

    // Generate analysis
    const analysis = generateWeeklyAnalysis(data);
    console.log(`  │  Sales trend:    ${analysis.salesDirection} (${analysis.salesChange.toFixed(1)}%)`);
    console.log(`  │  ACoS:           ${analysis.acos.toFixed(2)}% (${analysis.acosDirection})`);

    // Send email — brandName mirrors the production worker's own fallback
    // (email-sequence.worker.ts): company_name first, then legacy seller_name.
    const brandName = user.company_name || user.seller_name || null;
    console.log(`  │  Brand name: ${brandName ?? '(none — falls back to no brand shown)'}`);
    console.log(`  │  Sending email to ${user.email}...`);
    await sendWeeklyReportEmail(user.email, user.name ?? 'there', pdfBuffer, analysis, user.id, brandName).catch(err => {
      console.error(`  │  ✗ Email failed: ${String(err)}`);
    });
    console.log(`  └─ ✓ Email sent!`);
  }
  console.log();
}

console.log('Done.');
process.exit(0);
