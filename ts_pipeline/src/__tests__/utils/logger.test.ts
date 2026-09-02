/**
 * Tests for utils/logger.
 *
 * WHY THE FORMAT IS A CONTRACT, NOT A DETAIL
 * This daemon runs in a container with no HTTP surface — the log stream IS the
 * only observability. Every line is a single self-contained JSON object, which is
 * what lets CloudWatch/Docker log drivers parse and index it. Two properties
 * carry that:
 *
 *   1. ONE line per entry. A multi-line entry (a pretty-printed object, or a
 *      message containing a raw newline) splits into fragments that the log
 *      driver reads as separate, unparseable records.
 *   2. warn/error go to STDERR, everything else to STDOUT. That split is how a
 *      container's error stream stays meaningful; sending everything to stdout
 *      makes "show me the errors" impossible.
 *
 * The stream capture lives in setup.ts, which replaces the two write methods —
 * so these tests observe the real logger rather than a stub of it.
 */

import { describe, expect, it, vi } from 'vitest';
import { logger } from '../../utils/logger';
import { logEntries, written } from '../setup';

const streamOf = (i = 0) => written[i]?.[0];

describe('the JSON envelope', () => {
  it('writes one parseable JSON object per call', () => {
    logger.info('report requested');

    expect(written).toHaveLength(1);
    expect(logEntries()[0]).toMatchObject({ level: 'info', message: 'report requested' });
  });

  it('terminates every line with exactly one newline', () => {
    // The log driver splits on newlines. A missing one merges two entries; an
    // extra one produces a blank record.
    logger.info('a');
    logger.warn('b');

    for (const [, text] of written) {
      expect(text.endsWith('\n')).toBe(true);
      expect(text.split('\n').filter(Boolean)).toHaveLength(1);
    }
  });

  it('stamps an ISO-8601 timestamp', () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date('2026-09-01T12:34:56.789Z'));
      logger.info('x');
      expect(logEntries()[0]!['ts']).toBe('2026-09-01T12:34:56.789Z');
    } finally {
      vi.useRealTimers();
    }
  });

  it('carries level and message on every entry', () => {
    for (const level of ['info', 'warn', 'error', 'debug'] as const) {
      written.length = 0;
      logger[level]('the message');
      expect(logEntries()[0]).toMatchObject({ level, message: 'the message' });
    }
  });

  it('merges the meta fields the pipeline uses for correlation', () => {
    // userId + eventId are what let an operator trace one tenant's one report
    // through requester → downloader → saver.
    logger.info('saved', { userId: 42, eventId: 907, action: 'adv_save' });

    expect(logEntries()[0]).toMatchObject({
      level: 'info',
      message: 'saved',
      userId: 42,
      eventId: 907,
      action: 'adv_save',
    });
  });

  it('accepts arbitrary extra meta keys', () => {
    logger.warn('no config', { key: 'SPONSORED_PRODUCTS/nope', retryCount: 3 });
    expect(logEntries()[0]).toMatchObject({ key: 'SPONSORED_PRODUCTS/nope', retryCount: 3 });
  });

  it('meta can OVERRIDE level and message — the spread runs last', () => {
    // `{ ts, level, message, ...meta }`. Not a hazard today (no caller passes
    // those keys) but the precedence is not obvious from the call site.
    logger.info('original', { message: 'overridden', level: 'error' } as never);
    expect(logEntries()[0]).toMatchObject({ message: 'overridden', level: 'error' });
  });

  it('omitting meta is safe', () => {
    expect(() => logger.info('bare')).not.toThrow();
    expect(Object.keys(logEntries()[0]!).sort()).toEqual(['level', 'message', 'ts']);
  });
});

describe('stream routing', () => {
  it('sends info and debug to STDOUT', () => {
    logger.info('i');
    expect(streamOf(0)).toBe('stdout');

    written.length = 0;
    logger.debug('d');
    expect(streamOf(0)).toBe('stdout');
  });

  it('sends warn and error to STDERR', () => {
    // What makes `docker logs --stderr` or a CloudWatch error filter useful.
    logger.warn('w');
    expect(streamOf(0)).toBe('stderr');

    written.length = 0;
    logger.error('e');
    expect(streamOf(0)).toBe('stderr');
  });

  it('routes a mixed sequence correctly and in order', () => {
    logger.info('1');
    logger.error('2');
    logger.debug('3');
    logger.warn('4');

    expect(written.map(([stream]) => stream)).toEqual(['stdout', 'stderr', 'stdout', 'stderr']);
    expect(logEntries().map((e) => e['message'])).toEqual(['1', '2', '3', '4']);
  });
});

describe('one line per entry, whatever the input', () => {
  it('ESCAPES a newline inside the message rather than emitting two lines', () => {
    // JSON.stringify turns a raw \n into the two characters \ and n, so a
    // multi-line error message stays one log record. Without that, a stack
    // trace passed as a message would shatter into unparseable fragments.
    logger.error('line one\nline two');

    expect(written).toHaveLength(1);
    const [, text] = written[0]!;
    expect(text.split('\n').filter(Boolean)).toHaveLength(1);
    expect(text).toContain('line one\\nline two');
    expect(logEntries()[0]!['message']).toBe('line one\nline two');
  });

  it('escapes a newline inside a META value too', () => {
    logger.error('failed', { detail: 'Error: boom\n    at foo()' });

    expect(written).toHaveLength(1);
    expect(logEntries()[0]!['detail']).toBe('Error: boom\n    at foo()');
  });

  it('escapes embedded quotes so the line stays valid JSON', () => {
    logger.warn('column "cost" is invalid');
    expect(logEntries()[0]!['message']).toBe('column "cost" is invalid');
  });

  it('handles unicode and emoji', () => {
    logger.info('রিপোর্ট সংরক্ষিত 🔐');
    expect(logEntries()[0]!['message']).toBe('রিপোর্ট সংরক্ষিত 🔐');
  });

  it('serialises a nested meta object on one line', () => {
    // JSON.stringify with no indent argument — never pretty-printed.
    logger.info('x', { config: { groupBy: ['campaign'], columns: ['date', 'clicks'] } } as never);

    expect(written).toHaveLength(1);
    expect(written[0]![1].split('\n').filter(Boolean)).toHaveLength(1);
  });

  it('handles an empty message', () => {
    logger.info('');
    expect(logEntries()[0]).toMatchObject({ level: 'info', message: '' });
  });

  it('survives a very long message without splitting it', () => {
    logger.error('x'.repeat(50_000));
    expect(written).toHaveLength(1);
    expect(written[0]![1].split('\n').filter(Boolean)).toHaveLength(1);
  });
});

describe('meta values JSON cannot represent', () => {
  it('DROPS an undefined meta value rather than writing "undefined"', () => {
    // JSON.stringify omits undefined properties. Better than the string
    // "undefined" appearing in a log field.
    logger.info('x', { userId: undefined });
    expect('userId' in logEntries()[0]!).toBe(false);
  });

  it('keeps a null meta value', () => {
    logger.info('x', { userId: null } as never);
    expect(logEntries()[0]!['userId']).toBeNull();
  });

  it('GAP: a CIRCULAR meta object THROWS out of the logger', () => {
    // JSON.stringify throws on a cycle, and `log()` has no try/catch — so the
    // throw propagates to the caller. A logger that can break the code it is
    // instrumenting is worth knowing about: an error handler that logs a
    // circular object would itself throw, masking the original failure.
    //
    // Not reachable today (every call site passes flat primitives), and pinned
    // rather than fixed because a try/catch here would silently swallow log
    // lines — arguably worse for a daemon whose only observability is the log.
    const circular: Record<string, unknown> = { name: 'loop' };
    circular['self'] = circular;

    expect(() => logger.error('failed', circular)).toThrow(TypeError);
    expect(written).toHaveLength(0);
  });

  it('GAP: a BigInt meta value also throws', () => {
    expect(() => logger.info('x', { id: 1n } as never)).toThrow(TypeError);
  });

  it('an Error object logs as {} — pass err.message instead', () => {
    // Error has no enumerable own properties, so JSON.stringify yields {}. Every
    // call site in the daemon already does `err instanceof Error ? err.message
    // : String(err)`; this is why.
    logger.error('failed', { err: new Error('the real cause') } as never);
    expect(logEntries()[0]!['err']).toEqual({});
  });
});
