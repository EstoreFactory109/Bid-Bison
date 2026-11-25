/**
 * Guards the raw SQL that writes rule rows against the real table definitions.
 *
 * Two services INSERT into master_rule_data and rule_management by hand rather than through
 * advertisingRepository: autopilot.service (its keyword-harvesting rule) and
 * onboarding-automation.service (the stock rule). Every other test in the suite mocks the
 * tenant pool, so a column that does not exist is invisible until the query reaches MySQL —
 * which is exactly what happened: both INSERTs named `advertising_type`, a field the UI
 * sends to the rule API and the API drops, and which has never been a column. Mocked, the
 * tests passed; in production every write would have failed with Unknown column.
 *
 * So this reads the SQL out of the source and checks each named column against the Drizzle
 * table. It is a cheap stand-in for the integration test neither service has.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getTableColumns } from 'drizzle-orm';
import { masterRuleData } from '../../migration/user_migrations/master_rule_data.js';
import { ruleManagement } from '../../migration/user_migrations/rule_management.js';

const here = dirname(fileURLToPath(import.meta.url));
const src = (p: string) => readFileSync(join(here, '../../', p), 'utf8');

const FILES = [
  'services/autopilot.service.ts',
  'services/onboarding-automation.service.ts',
  // Its rule reads too: get-rule named `last_run_at` on rule_management (a master_rule_data
  // column) from Sep to Nov 2026, and every rule's edit form opened blank.
  'repositories/advertising.repository.ts',
];

const TABLES: Record<string, Set<string>> = {
  master_rule_data: new Set(Object.values(getTableColumns(masterRuleData)).map((c) => c.name)),
  rule_management:  new Set(Object.values(getTableColumns(ruleManagement)).map((c) => c.name)),
};

/** Column names from `INSERT INTO <table> (a, b, c)`. */
function insertColumns(sql: string, table: string): string[][] {
  const re = new RegExp(`INSERT INTO ${table}\\s*\\(([^)]*)\\)`, 'gi');
  const out: string[][] = [];
  for (const m of sql.matchAll(re)) {
    out.push((m[1] ?? '').split(',').map((c) => c.trim()).filter(Boolean));
  }
  return out;
}

/** Column names from `UPDATE <table> SET a = ?, b = ?`. */
function updateColumns(sql: string, table: string): string[][] {
  const re = new RegExp(`UPDATE ${table}\\s+SET\\s+([\\s\\S]*?)\\s+WHERE`, 'gi');
  const out: string[][] = [];
  for (const m of sql.matchAll(re)) {
    const cols = (m[1] ?? '')
      .split(',')
      .map((part) => part.split('=')[0]?.trim() ?? '')
      .filter((c) => /^[a-z_]+$/.test(c));
    out.push(cols);
  }
  return out;
}

/** Plain column names from `SELECT a, b, c FROM <table>` (no aliases, expressions or `*`). */
function selectColumns(sql: string, table: string): string[][] {
  const re = new RegExp(`SELECT\\s+([a-z_,\\s]+?)\\s+FROM ${table}\\b`, 'gi');
  const out: string[][] = [];
  for (const m of sql.matchAll(re)) {
    out.push((m[1] ?? '').split(',').map((c) => c.trim()).filter((c) => /^[a-z_]+$/.test(c)));
  }
  return out;
}

describe('raw rule SQL only names columns that exist', () => {
  for (const file of FILES) {
    const sql = src(file);

    for (const [table, columns] of Object.entries(TABLES)) {
      const inserts = insertColumns(sql, table);
      const updates = updateColumns(sql, table);

      for (const [i, cols] of inserts.entries()) {
        it(`${file}: INSERT #${i + 1} into ${table}`, () => {
          const unknown = cols.filter((c) => !columns.has(c));
          expect(unknown, `columns not on ${table}`).toEqual([]);
        });
      }

      for (const [i, cols] of selectColumns(sql, table).entries()) {
        it(`${file}: SELECT #${i + 1} from ${table}`, () => {
          const unknown = cols.filter((c) => !columns.has(c));
          expect(unknown, `columns not on ${table}`).toEqual([]);
        });
      }

      for (const [i, cols] of updates.entries()) {
        it(`${file}: UPDATE #${i + 1} on ${table}`, () => {
          const unknown = cols.filter((c) => !columns.has(c));
          expect(unknown, `columns not on ${table}`).toEqual([]);
        });
      }
    }
  }

  it('is actually looking at something, the tables resolve to real column sets', () => {
    // A typo in a table import would make every check above pass vacuously.
    expect(TABLES['master_rule_data']!.size).toBeGreaterThan(10);
    expect(TABLES['rule_management']!.size).toBeGreaterThan(10);
    expect(TABLES['master_rule_data']!.has('advertising_type')).toBe(false);
  });
});
