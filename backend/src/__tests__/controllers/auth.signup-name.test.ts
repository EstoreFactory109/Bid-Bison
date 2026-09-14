/**
 * Tests for how signup turns the two name inputs into what the database stores.
 *
 * WHY THE COMPOSITION LIVES IN ONE PLACE
 * `users.name` is not just a display string. It is read by every lifecycle email,
 * by the team signup notification, and — permanently — by buildDbName(), which
 * turns it into the tenant database's slug (`esf_db_<hex>_john_smith`). If the
 * parts were joined at each of those call sites instead, a user could end up with
 * a database named after a half-empty name. So the controller composes it once and
 * everything downstream keeps reading a single field.
 *
 * WHAT THE EDGE CASES ARE
 *  - A caller that still posts a single `name` (anything integrating against this
 *    endpoint before the form changed) must keep working.
 *  - Whitespace-only parts are not a name, and must be rejected rather than
 *    silently producing " " — which would pass a truthiness check and then slug
 *    down to nothing.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';

const signup = vi.fn();

vi.mock('../../services/auth.service.js', () => ({
  authService: { signup: (...a: unknown[]) => signup(...a) },
}));

const { authController } = await import('../../controllers/auth.controller.js');

function mockRes() {
  const res = {
    statusCode: 0,
    body: undefined as unknown,
    status(code: number) { this.statusCode = code; return this; },
    json(payload: unknown) { this.body = payload; return this; },
  };
  return res;
}

/** Runs the controller against a body and returns what the service was handed. */
async function runSignup(body: Record<string, unknown>) {
  const res = mockRes();
  await authController.signup({ body } as never, res as never);
  return { res, passed: signup.mock.calls[0]?.[0] as Record<string, unknown> | undefined };
}

beforeEach(() => {
  vi.clearAllMocks();
  signup.mockResolvedValue({ message: 'OTP sent successfully' });
});

const VALID = { email: 'john@example.com', password: 'secret123' };

describe('name composition', () => {
  it('joins first and last into the single display name', async () => {
    const { passed } = await runSignup({ ...VALID, first_name: 'John', last_name: 'Smith' });

    expect(passed!['name']).toBe('John Smith');
    // The parts are kept too, so the two halves stay recoverable.
    expect(passed!['first_name']).toBe('John');
    expect(passed!['last_name']).toBe('Smith');
  });

  it('trims each part before joining', async () => {
    const { passed } = await runSignup({ ...VALID, first_name: '  John  ', last_name: ' Smith ' });

    expect(passed!['name']).toBe('John Smith');
    expect(passed!['first_name']).toBe('John');
  });

  it('still accepts a caller that posts only a full name', async () => {
    const { passed } = await runSignup({ ...VALID, name: 'Jane Doe' });

    expect(passed!['name']).toBe('Jane Doe');
    // Nothing to split on that would be trustworthy, so the parts stay unset
    // rather than guessed.
    expect(passed!['first_name']).toBeUndefined();
    expect(passed!['last_name']).toBeUndefined();
  });

  it('prefers the parts over a full name when both are sent', async () => {
    const { passed } = await runSignup({
      ...VALID, first_name: 'John', last_name: 'Smith', name: 'stale value',
    });

    expect(passed!['name']).toBe('John Smith');
  });
});

describe('validation', () => {
  it('rejects a signup with no name at all', async () => {
    const { res } = await runSignup({ ...VALID });

    expect(res.statusCode).toBe(400);
    expect(signup).not.toHaveBeenCalled();
  });

  it('rejects whitespace-only name parts', async () => {
    // " " is truthy. Without the trim this would compose to a blank name and then
    // slug to nothing, leaving the tenant DB named `esf_db_<hex>_user`.
    const { res } = await runSignup({ ...VALID, first_name: '   ', last_name: '  ' });

    expect(res.statusCode).toBe(400);
    expect(signup).not.toHaveBeenCalled();
  });

  it('names the fields the form actually shows in its error', async () => {
    const { res } = await runSignup({ ...VALID });

    expect(String((res.body as { message?: string }).message)).toContain('first_name');
  });

  it('still rejects a bad email and a short password', async () => {
    const bad = await runSignup({ email: 'nope', password: 'secret123', first_name: 'A', last_name: 'B' });
    expect(bad.res.statusCode).toBe(400);

    const short = await runSignup({ email: 'a@b.co', password: '123', first_name: 'A', last_name: 'B' });
    expect(short.res.statusCode).toBe(400);
  });
});
