/**
 * Tests for the email click-tracking redirect. Lifecycle flow emails get UTM
 * tags appended to the destination; clicks from the older email sequence must
 * keep redirecting exactly as before.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { generateClickToken } from '../../utils/click-track-token.util.js';

const insertClick = vi.fn();
const recordFirstClick = vi.fn();

vi.mock('../../repositories/email-click-event.repository.js', () => ({
  emailClickEventRepository: { insert: (...a: unknown[]) => insertClick(...a) },
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { recordFirstClick: (...a: unknown[]) => recordFirstClick(...a) },
}));

const { emailTrackController } = await import('../../controllers/email-track.controller.js');

function click(token?: string) {
  const res = { redirect: vi.fn() };
  void emailTrackController.click({ query: token ? { token } : {} } as never, res as never);
  return res.redirect.mock.calls[0] as [number, string];
}

beforeEach(() => {
  insertClick.mockResolvedValue(null);
  recordFirstClick.mockResolvedValue(undefined);
});

describe('emailTrackController.click', () => {
  it('redirects older-sequence clicks to the plain destination, unchanged', () => {
    expect(click(generateClickToken(7, 'connect', 'email1'))).toEqual([
      302, 'https://members.bidbison.com/onboarding-user',
    ]);
  });

  it('adds the flow\'s UTM tags for a lifecycle email click', () => {
    expect(click(generateClickToken(7, 'connect', 'flow1_email02'))).toEqual([
      302,
      'https://members.bidbison.com/onboarding-user?utm_source=email&utm_medium=lifecycle&utm_campaign=flow1_email02',
    ]);
  });

  it('still records the click either way', () => {
    click(generateClickToken(7, 'call_booking', 'flow1_email05'));
    expect(insertClick).toHaveBeenCalledWith('7', 'call_booking', 'flow1_email05');
  });

  it('sends a bad token to the app, untagged', () => {
    expect(click('garbage')).toEqual([302, 'https://members.bidbison.com/dashboard']);
  });
});
