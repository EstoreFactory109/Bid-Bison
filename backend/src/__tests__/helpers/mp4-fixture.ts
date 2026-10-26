/** A synthetic MP4 built box by box, for the video-check tests. */
const u32 = (n: number) => { const b = Buffer.alloc(4); b.writeUInt32BE(n >>> 0); return b; };
const u16 = (n: number) => { const b = Buffer.alloc(2); b.writeUInt16BE(n); return b; };
const box = (type: string, ...parts: Buffer[]) => { const body = Buffer.concat(parts); return Buffer.concat([u32(body.length + 8), Buffer.from(type, 'latin1'), body]); };
const full = (type: string, ...parts: Buffer[]) => box(type, u32(0), ...parts); // version 0, flags 0

export function track(o: { kind: 'vide' | 'soun'; codec: string; timescale: number; samples: number; delta: number; sampleSize: number; width?: number; height?: number; channels?: number; rate?: number; deltas?: number[] }) {
  const mdhd = full('mdhd', u32(0), u32(0), u32(o.timescale), u32(o.samples * o.delta), u32(0));
  const hdlr = full('hdlr', u32(0), Buffer.from(o.kind, 'latin1'), Buffer.alloc(12), Buffer.from('h\0'));
  const entry = o.kind === 'vide'
    ? box(o.codec, Buffer.alloc(6), u16(1), Buffer.alloc(16), u16(o.width ?? 0), u16(o.height ?? 0), Buffer.alloc(50))
    : box(o.codec, Buffer.alloc(6), u16(1), Buffer.alloc(8), u16(o.channels ?? 2), u16(16), u32(0), u32((o.rate ?? 48000) * 65536));
  const stsd = full('stsd', u32(1), entry);
  const sttsEntries = o.deltas ? o.deltas.map((d) => Buffer.concat([u32(o.samples / o.deltas!.length), u32(d)])) : [Buffer.concat([u32(o.samples), u32(o.delta)])];
  const stts = full('stts', u32(sttsEntries.length), ...sttsEntries);
  const stsz = full('stsz', u32(o.sampleSize), u32(o.samples));
  return box('trak', full('tkhd', Buffer.alloc(80)), box('mdia', mdhd, hdlr, box('minf', box('stbl', stsd, stts, stsz))));
}

export function mp4(v: Partial<Parameters<typeof track>[0]> = {}, a: Partial<Parameters<typeof track>[0]> | null = {}) {
  const video = track({ kind: 'vide', codec: 'avc1', timescale: 30000, samples: 900, delta: 1001, sampleSize: 125_000, width: 1920, height: 1080, ...v });
  const audio = a ? track({ kind: 'soun', codec: 'mp4a', timescale: 48000, samples: 1407, delta: 1024, sampleSize: 768, channels: 2, rate: 48000, ...a }) : Buffer.alloc(0);
  return Buffer.concat([box('ftyp', Buffer.from('isom'), u32(512)), box('moov', full('mvhd', u32(0), u32(0), u32(1000), u32(30030), Buffer.alloc(80)), video, audio)]);
}
