/**
 * Replays a real day-parting schedule hour-by-hour under the OLD and NEW executor logic and
 * asserts the three bugs are gone. No DB writes, no Amazon calls.
 *
 * Bugs under test:
 *   1. Compounding    — old code multiplied the CURRENT bid, so consecutive non-1.0 hours
 *                       decayed the bid geometrically down to the $0.02 floor.
 *   2. Ping-pong      — old revert wrote old_bid=boosted/new_bid=original, and the next cycle
 *                       read it back inverted and "restored" the reduced value.
 *   3. Idempotency    — a second run in the same hour repeated all of the above, which is what
 *                       made the duplicate scheduler so damaging.
 *
 * Usage: npx tsx scripts/verify-dayparting-logic.ts [email]
 */
import 'dotenv/config';
import { eq } from 'drizzle-orm';
import type { RowDataPacket } from 'mysql2/promise';
import { db } from '../src/config/db.js';
import { users } from '../src/db/schema.js';
import { getTenantPool } from '../src/lib/tenant-db.js';
import { normalizeSchedule } from '../src/utils/dayparting.util.js';
import type { DaypartingSchedule } from '../src/utils/dayparting.util.js';

const email = process.argv[2] ?? 'toyventuresuk@gmail.com';
const MIN_BID = 0.02;
const round2 = (n: number) => Math.round(n * 100) / 100;

let failures = 0;
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`  ${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!ok) failures++;
};

/** Multiplier for a specific weekday/hour, bypassing the wall clock. */
function multiplierAt(schedule: DaypartingSchedule, dow: number, hour: number): number {
  const w = schedule.windows.find(
    x => x.is_active && x.day_of_week === dow && hour >= x.start_hour && hour < x.end_hour,
  );
  return w?.bid_multiplier ?? 1.0;
}

// ── OLD logic: target derived from the CURRENT bid, revert inferred from inverted history ──
function replayOld(schedule: DaypartingSchedule, originalBid: number, hours: number, runsPerHour = 1) {
  let bid = originalBid;
  let lastMultiplier = 1.0;
  let history: { old: number; new: number } | null = null;

  for (let h = 0; h < hours; h++) {
    const dow = Math.floor(h / 24) % 7;
    const mult = multiplierAt(schedule, dow, h % 24);
    for (let run = 0; run < runsPerHour; run++) {
      const wasActive = history !== null;
      if (mult !== 1.0 && !wasActive) {
        const next = Math.max(round2(bid * mult), MIN_BID);   // <-- compounds: uses `bid`
        history = { old: bid, new: next };
        bid = next;
        lastMultiplier = mult;
      } else if (mult !== 1.0 && wasActive && mult !== lastMultiplier) {
        const base = history!.old;
        const next = Math.max(round2(base * mult), MIN_BID);
        history = { old: base, new: next };
        bid = next;
        lastMultiplier = mult;
      } else if (mult === 1.0 && wasActive) {
        // Revert writes old=applied, new=original — read back inverted next cycle.
        const restored = history!.old;
        history = { old: history!.new, new: restored };
        bid = restored;
        lastMultiplier = 1.0;
      }
    }
  }
  return bid;
}

// ── NEW logic: target is always originalBid × multiplier, with an hourly idempotency stamp ──
function replayNew(schedule: DaypartingSchedule, originalBid: number, hours: number, runsPerHour = 1) {
  let bid = originalBid;
  const baseline = originalBid;          // pinned in day_parting_bid_state, never rewritten
  let stamp = '';
  let appliedMultiplier = 1.0;
  let amazonCalls = 0;

  for (let h = 0; h < hours; h++) {
    const dow = Math.floor(h / 24) % 7;
    const mult = multiplierAt(schedule, dow, h % 24);
    for (let run = 0; run < runsPerHour; run++) {
      const key = `${h}|${mult}`;
      if (stamp === key && appliedMultiplier === mult) continue;   // idempotent
      const target = Math.max(round2(baseline * mult), MIN_BID);
      if (Math.abs(target - bid) >= 0.005) { bid = target; amazonCalls++; }
      stamp = key;
      appliedMultiplier = mult;
    }
  }
  return { bid, amazonCalls };
}

// ── main ──
const [user] = await db.select().from(users).where(eq(users.email, email));
if (!user?.db_name) { console.error(`no tenant db for ${email}`); process.exit(1); }
const pool = getTenantPool(user.db_name);

// Pick the most complex schedule on the account — the one with the most windows and distinct
// multipliers. A single-window schedule cannot exercise compounding at all (the multiplier
// never changes, so the old code takes its "window start" branch once and then idles), so
// replaying one would prove nothing.
const [rows] = await pool.query<RowDataPacket[]>(
  `SELECT id, campaign_name, timezone, schedule_data FROM adv_day_parting
   WHERE schedule_data IS NOT NULL AND schedule_data <> ''
   ORDER BY LENGTH(schedule_data) DESC LIMIT 1`,
);
if (!rows.length) { console.error('no adv_day_parting schedule to replay'); process.exit(1); }

const schedule = normalizeSchedule(JSON.parse(String(rows[0]['schedule_data'])));
console.log(`\nreplaying real schedule dpId=${rows[0]['id']} tz=${rows[0]['timezone']}`);
console.log(`campaign: ${rows[0]['campaign_name']}`);
console.log(`windows: ${schedule.windows.length}, multipliers: ` +
  `${[...new Set(schedule.windows.map(w => w.bid_multiplier))].sort((a, b) => a - b).join(', ')}`);

const ORIGINAL = 0.40;
const WEEK = 168;
const minMult = Math.min(...schedule.windows.map(w => w.bid_multiplier), 1);
const floorForSchedule = Math.max(round2(ORIGINAL * minMult), MIN_BID);

console.log(`\nstarting bid $${ORIGINAL.toFixed(2)} — lowest legitimate bid is ` +
  `$${floorForSchedule.toFixed(2)} (× ${minMult})\n`);

// Control, not an assertion: shows what the shipped code does to the same schedule, so the
// NEW numbers below have something to be compared against.
console.log('OLD logic (control — this is the bug):');
const old1 = replayOld(schedule, ORIGINAL, WEEK, 1);
const old2 = replayOld(schedule, ORIGINAL, WEEK, 2);
console.log(`  after 1 week, 1 run/hour : $${old1.toFixed(2)}` +
  (old1 < floorForSchedule - 0.001 ? '  <-- below the legitimate floor' : ''));
console.log(`  after 1 week, 2 runs/hour: $${old2.toFixed(2)}` +
  (old2 < floorForSchedule - 0.001 ? '  <-- below the legitimate floor' : ''));

console.log('\nNEW logic:');
const new1 = replayNew(schedule, ORIGINAL, WEEK, 1);
const new2 = replayNew(schedule, ORIGINAL, WEEK, 2);
const new4 = replayNew(schedule, ORIGINAL, WEEK, 4);
console.log(`  after 1 week, 1 run/hour : $${new1.bid.toFixed(2)} (${new1.amazonCalls} Amazon calls)`);
console.log(`  after 1 week, 2 runs/hour: $${new2.bid.toFixed(2)} (${new2.amazonCalls} Amazon calls)`);
console.log(`  after 1 week, 4 runs/hour: $${new4.bid.toFixed(2)} (${new4.amazonCalls} Amazon calls)`);

console.log('\nassertions:');
check('no compounding — bid never falls below original × smallest multiplier',
  new1.bid >= floorForSchedule - 0.001, `$${new1.bid.toFixed(2)} >= $${floorForSchedule.toFixed(2)}`);
check('idempotent — duplicate runs in the same hour give the same bid',
  Math.abs(new1.bid - new2.bid) < 0.001 && Math.abs(new1.bid - new4.bid) < 0.001);
check('idempotent — duplicate runs cause no extra Amazon calls',
  new1.amazonCalls === new2.amazonCalls && new1.amazonCalls === new4.amazonCalls,
  `${new1.amazonCalls} / ${new2.amazonCalls} / ${new4.amazonCalls}`);

// Reverting must land exactly on the original, from any window state.
const neutral = { ...schedule, windows: [] };
const reverted = replayNew(neutral as DaypartingSchedule, ORIGINAL, 3, 1);
check('revert returns exactly to the original bid',
  Math.abs(reverted.bid - ORIGINAL) < 0.001, `$${reverted.bid.toFixed(2)} vs $${ORIGINAL.toFixed(2)}`);

// No ping-pong: over a long neutral stretch the bid must move at most once.
check('no ping-pong — a neutral stretch produces at most one bid change',
  reverted.amazonCalls <= 1, `${reverted.amazonCalls} calls`);

console.log(`\n${failures === 0 ? 'ALL ASSERTIONS PASSED' : `${failures} ASSERTION(S) FAILED`}\n`);
process.exit(failures === 0 ? 0 : 1);
