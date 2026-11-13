/**
 * Writes the AI progress report PDF for any period.
 *
 *   REDIS_HOST=127.0.0.1 npx tsx scripts/ai-progress-report.ts [from] [to] [outfile]
 *
 * `from` defaults to the first day the AI did anything (first AI strategy change, AI check or
 * Autopilot plan, across every account), `to` to yesterday, `outfile` to
 * ../ai-reports/ai-progress-<from>-to-<to>.pdf. Read-only: SELECTs only, no Amazon call, no
 * email. Services only (importing a worker module would start a real BullMQ worker).
 */
import 'dotenv/config';
import { mkdirSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileURLToPath } from 'url';

// Never reach a remote Redis from a script: the services import queue modules.
process.env['REDIS_HOST'] = '127.0.0.1';
process.env['REDIS_TLS'] = 'false';

const { aiProgressReportService, earliestAiDay } = await import('../src/services/ai-progress-report.service.js');
const { addDays, todayYmd } = await import('../src/utils/time.util.js');
const { pool } = await import('../src/config/db.js');

const isDay = (s: string | undefined): s is string => !!s && /^\d{4}-\d{2}-\d{2}$/.test(s);
const [argFrom, argTo, argOut] = process.argv.slice(2);
if ((argFrom && !isDay(argFrom)) || (argTo && !isDay(argTo))) {
  console.error('Usage: npx tsx scripts/ai-progress-report.ts [YYYY-MM-DD from] [YYYY-MM-DD to] [outfile]');
  process.exit(1);
}

const started = Date.now();
const from = argFrom ?? (await earliestAiDay()) ?? addDays(todayYmd(), -30);
const to = argTo ?? addDays(todayYmd(), -1);
console.log(`AI progress report ${from} to ${to}: building...`);

const data = await aiProgressReportService.build({ from, to });
const pdf = await aiProgressReportService.renderPdf(data);
const here = dirname(fileURLToPath(import.meta.url));
const out = resolve(argOut ?? resolve(here, '../../ai-reports', `ai-progress-${from}-to-${to}.pdf`));
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, pdf);

const t = data.totals;
console.log(`Wrote ${out} (${Math.round(pdf.length / 1024)} KB) in ${Math.round((Date.now() - started) / 1000)} s`);
console.log(`Accounts ${t.accounts} (failed ${t.failed}), changes ${t.changes} (${t.raised} up, ${t.lowered} down), verdicts ${t.worked} worked / ${t.flat} flat / ${t.worse} worse`);
for (const a of data.accounts) {
  console.log(`  #${a.user_id} ${a.name} ${a.marketplace}: ${a.error ? `ERROR ${a.error}` : `${a.summary.changes} changes, ${a.summary.checks} checks, ${a.verdicts.worked}/${a.verdicts.flat}/${a.verdicts.worse}`}`);
}
if (t.hurt.length) console.log(`Hurt:\n  ${t.hurt.join('\n  ')}`);

await pool.end().catch(() => undefined);
process.exit(0);
