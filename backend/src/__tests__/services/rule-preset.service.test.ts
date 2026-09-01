/**
 * Tests for chunkCampaignMap — splitting a strategy's campaign list to fit the
 * `campaign_list` TEXT column.
 *
 * WHY BYTES AND NOT CHARACTERS
 * MySQL TEXT holds ~64KB of BYTES. A JP or CN campaign name is 3 bytes per
 * character in UTF-8, so a map that looks comfortably short by `.length` can
 * overflow the column — and MySQL TRUNCATES silently in non-strict mode, leaving
 * invalid JSON that fails to parse on the next read. Measuring
 * `Buffer.byteLength` is what makes the 50,000 budget meaningful.
 *
 * THE INVARIANT THAT MATTERS MOST
 * Every campaign id must appear exactly once across the returned chunks. A
 * dropped id means that campaign silently stops being managed by the strategy;
 * a duplicated one means its bid is adjusted twice per run.
 */

import { describe, expect, it } from 'vitest';
import { chunkCampaignMap } from '../../services/rule-preset.service.js';

const bytesOf = (chunk: Record<string, string>) =>
  Buffer.byteLength(JSON.stringify(chunk), 'utf8');

/** A map of `count` campaigns whose names are `nameLen` chars of `char`. */
const mapOf = (count: number, nameLen = 10, char = 'a') =>
  Object.fromEntries(
    Array.from({ length: count }, (_, i) => [`camp-${i}`, char.repeat(nameLen)]),
  );

describe('the every-id-exactly-once invariant', () => {
  it('preserves every id across chunks', () => {
    const map = mapOf(2000, 30);
    const chunks = chunkCampaignMap(map);

    const seen = chunks.flatMap((c) => Object.keys(c));
    expect(seen).toHaveLength(Object.keys(map).length);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.sort()).toEqual(Object.keys(map).sort());
  });

  it('preserves every VALUE, not just the keys', () => {
    const map = { a: 'Alpha', b: 'Beta', c: 'Gamma' };
    const merged = Object.assign({}, ...chunkCampaignMap(map));
    expect(merged).toEqual(map);
  });

  it('never duplicates an id, even at a chunk boundary', () => {
    // The rollback path (`delete cur[id]` then start a new chunk with it) is
    // exactly where a duplicate would appear.
    const chunks = chunkCampaignMap(mapOf(500, 200), 5_000);
    const seen = chunks.flatMap((c) => Object.keys(c));
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('round-trips through JSON exactly, chunk by chunk', () => {
    const map = mapOf(300, 50);
    const restored = Object.assign(
      {},
      ...chunkCampaignMap(map).map((c) => JSON.parse(JSON.stringify(c))),
    );
    expect(restored).toEqual(map);
  });
});

describe('size budget', () => {
  it('keeps every chunk within the byte budget', () => {
    for (const chunk of chunkCampaignMap(mapOf(2000, 30), 5_000)) {
      expect(bytesOf(chunk)).toBeLessThanOrEqual(5_000);
    }
  });

  it('measures BYTES, so multi-byte names chunk sooner than ASCII', () => {
    // 100 campaigns with 3-byte-per-char Japanese names must produce more
    // chunks than the same count with ASCII names of the same length.
    const ascii = chunkCampaignMap(mapOf(100, 20, 'a'), 2_000);
    const japanese = chunkCampaignMap(mapOf(100, 20, '広'), 2_000);
    expect(japanese.length).toBeGreaterThan(ascii.length);
  });

  it('a multi-byte map still respects the budget in bytes, not characters', () => {
    for (const chunk of chunkCampaignMap(mapOf(200, 30, '広'), 3_000)) {
      expect(bytesOf(chunk)).toBeLessThanOrEqual(3_000);
      // And the char count is well under, which is the whole point.
      expect(JSON.stringify(chunk).length).toBeLessThan(3_000);
    }
  });

  it('a small map is a single chunk', () => {
    const map = { a: 'Alpha', b: 'Beta' };
    expect(chunkCampaignMap(map)).toEqual([map]);
  });

  it('defaults to a 50,000-byte budget, safely under the 64KB TEXT limit', () => {
    for (const chunk of chunkCampaignMap(mapOf(5000, 40))) {
      expect(bytesOf(chunk)).toBeLessThanOrEqual(50_000);
    }
  });

  it('honours an explicit budget', () => {
    const tight = chunkCampaignMap(mapOf(100, 20), 500);
    const loose = chunkCampaignMap(mapOf(100, 20), 50_000);
    expect(tight.length).toBeGreaterThan(loose.length);
  });
});

describe('the oversized-single-entry guard', () => {
  it('keeps a single entry that alone exceeds the budget, rather than looping', () => {
    // The `Object.keys(cur).length > 1` guard. Without it, an entry larger than
    // the budget would be rolled back into a fresh chunk forever. Better to
    // emit an over-budget chunk (which MySQL may truncate, loudly) than to hang
    // the request.
    const huge = { 'camp-1': 'x'.repeat(5_000) };
    const chunks = chunkCampaignMap(huge, 1_000);

    expect(chunks).toHaveLength(1);
    expect(chunks[0]).toEqual(huge);
    expect(bytesOf(chunks[0]!)).toBeGreaterThan(1_000);
  });

  it('isolates an oversized entry into its own chunk without losing its neighbours', () => {
    const map = {
      small1: 'a',
      huge: 'x'.repeat(5_000),
      small2: 'b',
    };
    const chunks = chunkCampaignMap(map, 1_000);
    const merged = Object.assign({}, ...chunks);

    expect(merged).toEqual(map);
    expect(chunks.length).toBeGreaterThan(1);
  });

  it('terminates on a map of entirely oversized entries', () => {
    const map = mapOf(10, 5_000);
    const chunks = chunkCampaignMap(map, 100);
    expect(chunks).toHaveLength(10);
    expect(Object.assign({}, ...chunks)).toEqual(map);
  });
});

describe('degenerate input', () => {
  it('an empty map yields NO chunks, not one empty chunk', () => {
    // A `[{}]` return would write an empty JSON object over a real campaign
    // list; an empty array lets the caller skip the write entirely.
    expect(chunkCampaignMap({})).toEqual([]);
  });

  it('a single entry yields exactly one chunk', () => {
    expect(chunkCampaignMap({ a: 'Alpha' })).toEqual([{ a: 'Alpha' }]);
  });

  it('handles empty-string values', () => {
    const map = { a: '', b: '' };
    expect(Object.assign({}, ...chunkCampaignMap(map))).toEqual(map);
  });

  it('handles a budget of 0 by isolating every entry', () => {
    const map = mapOf(5, 5);
    const chunks = chunkCampaignMap(map, 0);
    expect(chunks).toHaveLength(5);
    expect(Object.assign({}, ...chunks)).toEqual(map);
  });

  it('never returns an empty chunk', () => {
    for (const budget of [0, 1, 100, 1_000, 50_000]) {
      for (const chunk of chunkCampaignMap(mapOf(50, 40), budget)) {
        expect(Object.keys(chunk).length, `budget=${budget}`).toBeGreaterThan(0);
      }
    }
  });

  it('handles names containing JSON-significant characters', () => {
    const map = {
      a: 'Say "hello"',
      b: 'back\\slash',
      c: 'new\nline',
      d: 'tab\there',
    };
    expect(Object.assign({}, ...chunkCampaignMap(map))).toEqual(map);
  });

  it('handles emoji in names, which are 4 bytes each', () => {
    const map = mapOf(50, 10, '🔐');
    const chunks = chunkCampaignMap(map, 2_000);
    for (const chunk of chunks) expect(bytesOf(chunk)).toBeLessThanOrEqual(2_000);
    expect(Object.assign({}, ...chunks)).toEqual(map);
  });
});

describe('behaviour and performance', () => {
  it('does not mutate the input map', () => {
    const map = mapOf(200, 30);
    const snapshot = JSON.stringify(map);
    chunkCampaignMap(map, 1_000);
    expect(JSON.stringify(map)).toBe(snapshot);
  });

  it('preserves insertion order across the chunk sequence', () => {
    const map = Object.fromEntries(Array.from({ length: 100 }, (_, i) => [`c${i}`, 'x'.repeat(30)]));
    const flattened = chunkCampaignMap(map, 800).flatMap((c) => Object.keys(c));
    expect(flattened).toEqual(Object.keys(map));
  });

  it('handles a large real-world account without quadratic blow-up', () => {
    // 5,102 campaigns is the account size that originally exposed the Amazon
    // include[]-cap bug elsewhere in this codebase — a realistic upper bound.
    const map = mapOf(5_102, 40);
    const start = Date.now();
    const chunks = chunkCampaignMap(map);
    const elapsed = Date.now() - start;

    expect(Object.assign({}, ...chunks)).toEqual(map);
    expect(elapsed).toBeLessThan(5_000);
  });

  it('is deterministic — the same map always chunks identically', () => {
    const map = mapOf(300, 40);
    expect(chunkCampaignMap(map, 2_000)).toEqual(chunkCampaignMap(map, 2_000));
  });
});
