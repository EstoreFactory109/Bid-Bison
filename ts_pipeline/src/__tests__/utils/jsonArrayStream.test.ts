/** Reading a report's JSON array row by row from a stream (utils/jsonArrayStream.ts). */
import { describe, it, expect } from 'vitest';
import { readJsonArray } from '../../utils/jsonArrayStream';

async function* chunksOf(text: string | Buffer, size: number): AsyncGenerator<string | Buffer> {
  for (let i = 0; i < text.length; i += size) yield text.slice(i, i + size);
}
async function all(src: AsyncIterable<string | Buffer>) {
  const out: Record<string, unknown>[] = [];
  for await (const r of readJsonArray(src)) out.push(r);
  return out;
}

const ROWS = [
  { date: '2026-11-01', keyword: 'a "quoted" {brace} [bracket]', cost: 1.5, nested: { a: [1, { b: '}' }] } },
  { date: '2026-11-02', keyword: 'back\\slash \\" end', cost: null, emoji: 'café ☕ 日本' },
  { date: '2026-11-03', keyword: '', cost: 0, list: [] },
];

describe('readJsonArray', () => {
  it('gives the same rows as JSON.parse, whatever the chunk size', async () => {
    const text = JSON.stringify(ROWS);
    for (const size of [1, 2, 7, 64, text.length]) {
      expect(await all(chunksOf(text, size))).toEqual(ROWS);
    }
  });

  it('handles a multi-byte character split between two Buffer chunks', async () => {
    const buf = Buffer.from(JSON.stringify(ROWS), 'utf8');
    expect(await all(chunksOf(buf, 3))).toEqual(ROWS);
  });

  it('reads an empty array and whitespace around it', async () => {
    expect(await all(chunksOf(' \n[ ]\n ', 2))).toEqual([]);
    expect(await all(chunksOf('[\n  {"a":1} ,\n {"a":2}\n]', 4))).toEqual([{ a: 1 }, { a: 2 }]);
  });

  it('throws on a cut-off file instead of saving half of it silently', async () => {
    const text = JSON.stringify(ROWS);
    await expect(all(chunksOf(text.slice(0, text.length - 10), 16))).rejects.toThrow(/ended before/);
    await expect(all(chunksOf('', 4))).rejects.toThrow(/empty/);
  });

  it('throws on something that is not an array of objects', async () => {
    await expect(all(chunksOf('{"a":1}', 4))).rejects.toThrow(/not a JSON array/);
    await expect(all(chunksOf('[1,2]', 4))).rejects.toThrow(/non-object/);
  });
});
