import { describe, expect, it } from 'vitest';
import { MySqlDialect } from 'drizzle-orm/mysql-core';
import {
  BRAND_NAMES_MAX_LENGTH, joinBrandNames, likeContains, normaliseSearch, squashSeparators,
} from '../../utils/search-text.util.js';
import { searchCondition } from '../../repositories/user-management.repository.js';
import { users } from '../../db/schema.js';

describe('search text helpers', () => {
  it('keeps the phrase whole, trimming and collapsing spaces', () => {
    expect(normaliseSearch('  That   Mouse ')).toBe('That Mouse');
    expect(normaliseSearch(undefined)).toBe('');
  });

  it('removes spaces, hyphens and underscores', () => {
    expect(squashSeparators('Sleep-Mate')).toBe('SleepMate');
    expect(squashSeparators('that mouse')).toBe('thatmouse');
    expect(squashSeparators('a_b c-d')).toBe('abcd');
  });

  it('escapes LIKE wildcards typed by the person', () => {
    expect(likeContains('50% off_now')).toBe('%50\\% off\\_now%');
    expect(likeContains('a\\b')).toBe('%a\\\\b%');
  });

  it('joins distinct brand names and fits the column', () => {
    expect(joinBrandNames(['That Mouse', 'JackStone', 'that mouse', null, ' ', 'null '])).toBe('That Mouse | JackStone | null');
    expect(joinBrandNames([])).toBeNull();
    const many = Array.from({ length: 100 }, (_, i) => `Brand number ${i}`);
    const joined = joinBrandNames(many)!;
    expect(joined.length).toBeLessThanOrEqual(BRAND_NAMES_MAX_LENGTH);
    expect(joined.endsWith('Brand number')).toBe(false);
  });
});

describe('searchCondition (Manage Users search)', () => {
  const dialect = new MySqlDialect();
  const render = (raw: string) => {
    const cond = searchCondition(raw, [users.name, users.brand_names]);
    return cond ? dialect.sqlToQuery(cond) : undefined;
  };

  it('is empty for a blank search', () => {
    expect(render('   ')).toBeUndefined();
  });

  it('matches the whole phrase, and the phrase with separators ignored, in every column', () => {
    const q = render(' That  Mouse ')!;
    expect(q.params).toEqual(['%That Mouse%', ' ', '-', '_', '%ThatMouse%', '%That Mouse%', ' ', '-', '_', '%ThatMouse%']);
    expect(q.sql).toContain('`users`.`brand_names` LIKE ?');
    expect(q.sql).toContain("REPLACE(REPLACE(REPLACE(`users`.`name`, ?, ''), ?, ''), ?, '') LIKE ?");
    expect(q.sql).not.toMatch(/\bnull\b/i);
  });

  it('a search of separators only uses the phrase alone', () => {
    const q = render('-')!;
    expect(q.params).toEqual(['%-%', '%-%']);
  });
});
