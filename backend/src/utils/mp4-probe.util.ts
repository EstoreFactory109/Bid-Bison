/**
 * mp4-probe.util.ts — reads what a video ad check needs straight from an MP4 file's boxes:
 * duration, frame size, codecs, frame rate (and whether it is constant), bitrates and the
 * audio format. Only box headers and sample tables are read, never the media data, so a
 * 500MB file costs a few small reads. No ffprobe on the servers, hence this.
 *
 * Box layout used (ISO/IEC 14496-12): moov > trak > tkhd, mdia > mdhd, hdlr,
 * minf > stbl > stsd, stts, stsz.
 */
import { promises as fs } from 'node:fs';

export interface Mp4Track {
  kind: 'video' | 'audio' | 'other';
  codec: string | null;          // stsd sample entry type, e.g. avc1, mp4v, mp4a
  durationSec: number;
  sampleCount: number;
  bytes: number;                 // sum of the sample sizes
  constantRate: boolean;         // one stts entry (ignoring a shorter last sample)
  width?: number;
  height?: number;
  channels?: number;
  sampleRate?: number;
}

export interface Mp4Probe {
  isMp4: boolean;
  brand: string | null;
  durationSec: number;
  tracks: Mp4Track[];
}

interface Reader { read(pos: number, len: number): Promise<Buffer>; size: number }

async function fileReader(path: string): Promise<Reader & { close(): Promise<void> }> {
  const fh = await fs.open(path, 'r');
  const size = (await fh.stat()).size;
  return {
    size,
    async read(pos, len) {
      const n = Math.max(0, Math.min(len, size - pos));
      const buf = Buffer.alloc(n);
      if (n) await fh.read(buf, 0, n, pos);
      return buf;
    },
    close: () => fh.close(),
  };
}

/** Reader over a Buffer, for the tests. */
export function bufferReader(buf: Buffer): Reader {
  return { size: buf.length, read: async (pos, len) => buf.subarray(pos, Math.min(buf.length, pos + len)) };
}

interface Box { type: string; start: number; content: number; end: number }

async function children(r: Reader, from: number, to: number): Promise<Box[]> {
  const out: Box[] = [];
  let pos = from;
  while (pos + 8 <= to) {
    const h = await r.read(pos, 16);
    if (h.length < 8) break;
    let size = h.readUInt32BE(0);
    const type = h.toString('latin1', 4, 8);
    let header = 8;
    if (size === 1) { size = Number(h.readBigUInt64BE(8)); header = 16; }
    else if (size === 0) size = to - pos;
    if (size < header || pos + size > to + 8) break;
    out.push({ type, start: pos, content: pos + header, end: Math.min(pos + size, to) });
    pos += size;
  }
  return out;
}

const find = (boxes: Box[], type: string): Box | undefined => boxes.find((b) => b.type === type);

async function track(r: Reader, trak: Box): Promise<Mp4Track | null> {
  const t = await children(r, trak.content, trak.end);
  const tkhd = find(t, 'tkhd');
  const mdia = find(t, 'mdia');
  if (!mdia) return null;
  const m = await children(r, mdia.content, mdia.end);
  const mdhd = find(m, 'mdhd');
  const hdlr = find(m, 'hdlr');
  const minf = find(m, 'minf');
  if (!mdhd || !hdlr || !minf) return null;

  const md = await r.read(mdhd.content, 32);
  const v1 = md[0] === 1;
  const timescale = v1 ? md.readUInt32BE(20) : md.readUInt32BE(12);
  const duration = v1 ? Number(md.readBigUInt64BE(24)) : md.readUInt32BE(16);
  const handler = (await r.read(hdlr.content + 8, 4)).toString('latin1');
  const kind: Mp4Track['kind'] = handler === 'vide' ? 'video' : handler === 'soun' ? 'audio' : 'other';

  const stbl = find(await children(r, minf.content, minf.end), 'stbl');
  const s = stbl ? await children(r, stbl.content, stbl.end) : [];
  const stsd = find(s, 'stsd');
  const stts = find(s, 'stts');
  const stsz = find(s, 'stsz');

  let codec: string | null = null;
  let width: number | undefined;
  let height: number | undefined;
  let channels: number | undefined;
  let sampleRate: number | undefined;
  if (stsd) {
    // version/flags (4) + entry count (4), then the first sample entry.
    const e = await r.read(stsd.content + 8, 40);
    if (e.length >= 8) codec = e.toString('latin1', 4, 8);
    if (kind === 'video' && e.length >= 36) { width = e.readUInt16BE(32); height = e.readUInt16BE(34); }
    if (kind === 'audio' && e.length >= 36) { channels = e.readUInt16BE(24); sampleRate = e.readUInt32BE(32) >>> 16; }
  }
  if (kind === 'video' && tkhd && (!width || !height)) {
    const th = await r.read(tkhd.content, 96);
    const off = th[0] === 1 ? 88 : 76;
    if (th.length >= off + 8) { width = th.readUInt32BE(off) >>> 16; height = th.readUInt32BE(off + 4) >>> 16; }
  }

  let constantRate = true;
  let sampleCount = 0;
  if (stts) {
    const head = await r.read(stts.content, 8);
    const n = head.readUInt32BE(4);
    const entries = await r.read(stts.content + 8, Math.min(n, 100_000) * 8);
    const deltas: number[] = [];
    for (let i = 0; i + 8 <= entries.length; i += 8) {
      sampleCount += entries.readUInt32BE(i);
      deltas.push(entries.readUInt32BE(i + 4));
    }
    // A last entry of one shorter sample is normal at the end of a constant-rate stream.
    const main = deltas.length > 1 && entries.readUInt32BE(entries.length - 8) === 1 ? deltas.slice(0, -1) : deltas;
    constantRate = new Set(main).size <= 1;
  }

  let bytes = 0;
  if (stsz) {
    const head = await r.read(stsz.content, 12);
    const fixed = head.readUInt32BE(4);
    const count = head.readUInt32BE(8);
    if (!sampleCount) sampleCount = count;
    if (fixed) bytes = fixed * count;
    else {
      // Read the size table in slices; a 60s 30fps video has ~1,800 entries, audio ~2,800.
      for (let i = 0; i < count; i += 65_536) {
        const n = Math.min(65_536, count - i);
        const sizes = await r.read(stsz.content + 12 + i * 4, n * 4);
        for (let j = 0; j + 4 <= sizes.length; j += 4) bytes += sizes.readUInt32BE(j);
      }
    }
  }

  return {
    kind, codec, durationSec: timescale ? duration / timescale : 0, sampleCount, bytes, constantRate,
    ...(width !== undefined && { width }), ...(height !== undefined && { height }),
    ...(channels !== undefined && { channels }), ...(sampleRate !== undefined && { sampleRate }),
  };
}

export async function probeMp4Reader(r: Reader): Promise<Mp4Probe> {
  const top = await children(r, 0, r.size);
  const ftyp = find(top, 'ftyp');
  const moov = find(top, 'moov');
  if (!ftyp || !moov) return { isMp4: false, brand: null, durationSec: 0, tracks: [] };
  const brand = (await r.read(ftyp.content, 4)).toString('latin1');
  const inner = await children(r, moov.content, moov.end);
  let durationSec = 0;
  const mvhd = find(inner, 'mvhd');
  if (mvhd) {
    const mv = await r.read(mvhd.content, 32);
    const v1 = mv[0] === 1;
    const ts = v1 ? mv.readUInt32BE(20) : mv.readUInt32BE(12);
    const d = v1 ? Number(mv.readBigUInt64BE(24)) : mv.readUInt32BE(16);
    durationSec = ts ? d / ts : 0;
  }
  const tracks = (await Promise.all(inner.filter((b) => b.type === 'trak').map((b) => track(r, b)))).filter((x): x is Mp4Track => x !== null);
  return { isMp4: true, brand, durationSec, tracks };
}

export async function probeMp4File(path: string): Promise<Mp4Probe> {
  const r = await fileReader(path);
  try { return await probeMp4Reader(r); } catch { return { isMp4: false, brand: null, durationSec: 0, tracks: [] }; } finally { await r.close(); }
}
