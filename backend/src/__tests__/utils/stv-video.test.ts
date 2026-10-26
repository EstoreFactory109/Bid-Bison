/**
 * The Sponsored TV video check runs in the app before anything reaches Amazon, so its two
 * halves are pinned here against a synthetic MP4 built box by box: the probe must read the
 * right numbers out of the boxes, and the rules must accept a video that meets Amazon's
 * spec and name exactly what is wrong with one that does not.
 */
import { describe, expect, it } from 'vitest';
import { bufferReader, probeMp4Reader } from '../../utils/mp4-probe.util.js';
import { amazonFileName, checkStvVideo } from '../../utils/stv-video.util.js';

import { mp4 } from '../helpers/mp4-fixture.js';

describe('probeMp4', () => {
  it('reads duration, frame size, codecs, frame rate and bitrates from the boxes', async () => {
    const p = await probeMp4Reader(bufferReader(mp4()));
    expect(p.isMp4).toBe(true);
    const v = p.tracks.find((t) => t.kind === 'video')!;
    const a = p.tracks.find((t) => t.kind === 'audio')!;
    expect(v).toMatchObject({ codec: 'avc1', width: 1920, height: 1080, sampleCount: 900, bytes: 112_500_000, constantRate: true });
    expect(v.durationSec).toBeCloseTo(30.03, 2);
    expect(a).toMatchObject({ codec: 'mp4a', channels: 2, sampleRate: 48000 });
  });

  it('says a non-MP4 file is not an MP4', async () => {
    expect((await probeMp4Reader(bufferReader(Buffer.from('not a video at all')))).isMp4).toBe(false);
  });
});

describe('checkStvVideo', () => {
  const run = async (v = {}, a: object | null = {}, size = 120 * 1024 * 1024, country = 'US') =>
    checkStvVideo(await probeMp4Reader(bufferReader(mp4(v, a))), size, country);

  it('accepts a 30s 1080p 29.97fps H.264 video with AAC stereo', async () => {
    const r = await run();
    expect(r.errors).toEqual([]);
    expect(r.ok).toBe(true);
    expect(r.facts['fps']).toBeCloseTo(29.97, 2);
  });

  it('names each problem in plain words', async () => {
    const r = await run({ codec: 'hvc1', width: 1280, height: 720, samples: 600, sampleSize: 5_000 }, { channels: 1, rate: 22050 });
    const all = r.errors.join(' | ');
    expect(all).toMatch(/H\.264/);
    expect(all).toMatch(/1280x720.*1920x1080/);
    expect(all).toMatch(/seconds/);
    expect(all).toMatch(/8 Mbps/);
    expect(all).toMatch(/mono/);
    expect(all).toMatch(/44\.1 kHz or 48 kHz/);
    expect(all).not.toMatch(/[—–]/);
  });

  it('refuses a variable frame rate, no sound, and over 500MB', async () => {
    expect((await run({ deltas: [1001, 1201] })).errors.join(' ')).toMatch(/frame rate/);
    expect((await run({}, null)).errors.join(' ')).toMatch(/no sound track/);
    expect((await run({}, {}, 600 * 1024 * 1024)).errors.join(' ')).toMatch(/500 MB/);
  });

  it('uses the marketplace length list and warns below the Prime Video bitrate', async () => {
    // 20 seconds is allowed in the UK, not in the US.
    const twenty = { samples: 600 };
    expect((await run(twenty, {}, 80e6, 'US')).errors.join(' ')).toMatch(/15, 30, 45, 60 seconds/);
    expect((await run(twenty, {}, 80e6, 'UK')).errors.join(' ')).not.toMatch(/seconds/);
    expect((await run({ sampleSize: 40_000 })).warnings.join(' ')).toMatch(/Prime Video needs 15 Mbps/);
  });
});

describe('amazonFileName', () => {
  it('keeps to the [\\w]+.mp4 pattern Amazon requires', () => {
    expect(amazonFileName('My Summer ad (final).MP4', 7)).toBe('My_Summer_ad_final_7.mp4');
    expect(amazonFileName('...mp4', 7)).toBe('video_7.mp4');
    expect(/^[\w]+\.mp4$/.test(amazonFileName('ভিডিও.mp4', 1))).toBe(true);
  });
});
