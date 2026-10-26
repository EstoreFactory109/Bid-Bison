/**
 * stv-video.util.ts — Amazon's Sponsored TV / Streaming TV video rules, checked in the app
 * BEFORE anything is sent to Amazon, so a video that would be refused costs no API calls.
 * Source: https://advertising.amazon.com/resources/ad-specs/sponsoredtv (read Oct 2026).
 *
 *   MP4 (site-served ads), H.264 or MPEG-4 video, AAC audio; 16:9, at least 1920x1080;
 *   at most 500MB; 23.976 / 24 / 25 / 29.97 fps, constant; video at least 8 Mbps (15 for
 *   Prime Video); audio at least 192 kbps, 44.1 or 48 kHz, 2+ channels; durations per
 *   marketplace (the Prime Video list, the strictest common one).
 *
 * Pure, for the tests. Messages are for a seller: no em dashes.
 */
import type { Mp4Probe } from './mp4-probe.util.js';

export const STV_MAX_BYTES = 500 * 1024 * 1024;
export const STV_MIN_VIDEO_BPS = 8_000_000;
export const STV_PRIME_VIDEO_BPS = 15_000_000;
export const STV_MIN_AUDIO_BPS = 192_000;
const FPS = [23.976, 24, 25, 29.97];

/** Prime Video durations (seconds) by country, from the spec page. */
const DURATIONS: Record<string, number[]> = {
  US: [15, 30, 45, 60], CA: [15, 30, 45, 60],
  GB: [10, 15, 20, 30, 40, 60], UK: [10, 15, 20, 30, 40, 60], DE: [10, 15, 20, 30, 40, 60], AT: [10, 15, 20, 30, 40, 60],
  FR: [10, 15, 20, 30, 40, 60], IT: [10, 15, 20, 30, 40, 60], ES: [10, 15, 20, 30, 40, 60], BR: [10, 15, 20, 30, 40, 60], IN: [10, 15, 20, 30, 40, 60],
  MX: [15, 20, 30, 40, 60], AU: [15, 20, 30, 40, 60],
  JP: [15, 30],
};

export function allowedDurations(countryCode: string | null | undefined): number[] {
  return DURATIONS[String(countryCode ?? '').toUpperCase()] ?? DURATIONS['US']!;
}

export interface VideoCheck { ok: boolean; errors: string[]; warnings: string[]; facts: Record<string, unknown> }

export function checkStvVideo(p: Mp4Probe, sizeBytes: number, countryCode: string | null | undefined): VideoCheck {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!p.isMp4) {
    return { ok: false, errors: ['The file is not an MP4 video. Sponsored TV needs an MP4 file.'], warnings, facts: {} };
  }
  const v = p.tracks.find((t) => t.kind === 'video');
  const a = p.tracks.find((t) => t.kind === 'audio');
  const duration = v?.durationSec || p.durationSec;
  const fps = v && v.durationSec ? v.sampleCount / v.durationSec : 0;
  const vbps = v && v.durationSec ? (v.bytes * 8) / v.durationSec : 0;
  const abps = a && a.durationSec ? (a.bytes * 8) / a.durationSec : 0;
  const facts = {
    duration_sec: Math.round(duration * 100) / 100, width: v?.width ?? null, height: v?.height ?? null,
    video_codec: v?.codec ?? null, audio_codec: a?.codec ?? null, fps: Math.round(fps * 1000) / 1000,
    video_mbps: Math.round(vbps / 10_000) / 100, audio_kbps: Math.round(abps / 1000), sample_rate: a?.sampleRate ?? null,
    channels: a?.channels ?? null, size_mb: Math.round(sizeBytes / 10_485.76) / 100,
  };

  if (sizeBytes > STV_MAX_BYTES) errors.push(`The file is ${facts.size_mb} MB. The most Amazon accepts is 500 MB.`);
  if (!v) { errors.push('The file has no video track.'); return { ok: false, errors, warnings, facts }; }

  if (!['avc1', 'avc3', 'mp4v'].includes(String(v.codec))) {
    errors.push(`The video is encoded as ${v.codec ?? 'unknown'}. Amazon needs H.264 (or MPEG-4) video.`);
  }
  const w = v.width ?? 0; const h = v.height ?? 0;
  if (w < 1920 || h < 1080) errors.push(`The video is ${w}x${h}. Amazon needs at least 1920x1080.`);
  if (w && h && Math.abs(w / h - 16 / 9) > 0.01) errors.push(`The video is not 16:9 (it is ${w}x${h}). Amazon needs 16:9, without black bars.`);

  const durations = allowedDurations(countryCode);
  if (!durations.some((d) => Math.abs(duration - d) <= 0.5)) {
    errors.push(`The video is ${facts.duration_sec} seconds. In this marketplace it must be ${durations.join(', ')} seconds long.`);
  }
  if (!FPS.some((f) => Math.abs(fps - f) <= 0.05)) {
    errors.push(`The frame rate is ${facts.fps} fps. Amazon accepts 23.976, 24, 25 or 29.97 fps.`);
  } else if (!v.constantRate) {
    errors.push('The frame rate changes during the video. Amazon needs a constant frame rate.');
  }
  if (vbps < STV_MIN_VIDEO_BPS) errors.push(`The video bitrate is ${facts.video_mbps} Mbps. Amazon needs at least 8 Mbps.`);
  else if (vbps < STV_PRIME_VIDEO_BPS) warnings.push(`The video bitrate is ${facts.video_mbps} Mbps: fine for Fire TV and Twitch, but Prime Video needs 15 Mbps or more.`);

  if (!a) errors.push('The video has no sound track. Amazon needs AAC stereo audio.');
  else {
    if (a.codec !== 'mp4a') errors.push(`The audio is encoded as ${a.codec ?? 'unknown'}. Amazon needs AAC audio.`);
    if (a.sampleRate && ![44100, 48000].includes(a.sampleRate)) errors.push(`The audio sample rate is ${a.sampleRate} Hz. Amazon needs 44.1 kHz or 48 kHz.`);
    if ((a.channels ?? 0) < 2) errors.push('The audio is mono. Amazon needs at least 2 channels.');
    if (abps && abps < STV_MIN_AUDIO_BPS * 0.95) errors.push(`The audio bitrate is ${facts.audio_kbps} kbps. Amazon needs at least 192 kbps.`);
  }
  return { ok: errors.length === 0, errors, warnings, facts };
}

/** Amazon's upload file name pattern is `[\w]+\.mp4`: letters, digits and underscores only. */
export function amazonFileName(original: string, stamp = Date.now()): string {
  const base = String(original ?? '').replace(/\.[^.]*$/, '').replace(/[^A-Za-z0-9_]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 60) || 'video';
  return `${base}_${stamp}.mp4`;
}
