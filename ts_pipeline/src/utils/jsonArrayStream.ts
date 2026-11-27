/**
 * Reads a JSON array of objects from a text stream one element at a time, so a report of any
 * size never sits in memory whole (Amazon's Ads reports are one JSON array; a 30-day SP
 * targeting report on account 192 is 45 MB of text and 42,000 rows, a big account four times
 * that). Elements are found by tracking `{ }` depth outside strings, then each is JSON.parse'd
 * on its own. Only an array of objects is supported; anything else throws.
 */
export async function* readJsonArray(chunks: AsyncIterable<string | Buffer>): AsyncGenerator<Record<string, unknown>> {
  let buf = '';          // text not yet consumed: from the start of the current element
  let started = false;   // the opening '[' was seen
  let ended = false;     // the closing ']' was seen
  let depth = 0;         // object/array depth inside the current element
  let inString = false;
  let escaped = false;
  let elemStart = -1;    // index in buf where the current element starts
  let scanFrom = 0;      // index in buf where scanning resumes
  // A multi-byte character can be split between two chunks: decode as a stream.
  const decoder = new TextDecoder('utf-8');

  for await (const chunk of chunks) {
    buf += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
    let i = scanFrom;
    for (; i < buf.length; i++) {
      const c = buf[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
        continue;
      }
      if (!started) {
        if (c === '[') started = true;
        else if (!/\s/.test(c!)) throw new Error(`Report is not a JSON array (starts with "${c}")`);
        continue;
      }
      if (ended) {
        if (!/\s/.test(c!)) throw new Error('Unexpected text after the end of the report array');
        continue;
      }
      if (depth === 0) {
        if (c === '{') { depth = 1; elemStart = i; }
        else if (c === ']') ended = true;
        else if (c !== ',' && !/\s/.test(c!)) throw new Error(`Report array holds a non-object element ("${c}")`);
        continue;
      }
      if (c === '"') inString = true;
      else if (c === '{' || c === '[') depth++;
      else if (c === '}' || c === ']') {
        depth--;
        if (depth === 0) {
          yield JSON.parse(buf.slice(elemStart, i + 1)) as Record<string, unknown>;
          elemStart = -1;
        }
      }
    }
    // Keep only the unfinished element (or nothing) for the next chunk.
    if (elemStart >= 0) {
      buf = buf.slice(elemStart);
      scanFrom = i - elemStart;
      elemStart = 0;
    } else {
      buf = '';
      scanFrom = 0;
    }
  }
  if (!started) throw new Error('Report is empty, not a JSON array');
  if (!ended || depth !== 0) throw new Error('Report ended before the array closed (cut off?)');
}
