import { describe, expect, it } from 'vitest';
import { autopilotAdminStatus } from '../../utils/autopilot-guard.util.js';

describe('autopilotAdminStatus (Manage Users Autopilot flag)', () => {
  it('is on when any marketplace runs it, "Do it for me" winning over "Ask me first"', () => {
    expect(autopilotAdminStatus([{ mode: 'suggest', paused_at: null }, { mode: 'auto', paused_at: null }])).toBe('auto');
    expect(autopilotAdminStatus([{ mode: 'suggest', paused_at: null }, { mode: 'off', paused_at: null }])).toBe('suggest');
  });
  it('is paused when set up but every marketplace is paused', () => {
    expect(autopilotAdminStatus([{ mode: 'auto', paused_at: 1_760_000_000 }])).toBe('paused');
  });
  it('is null when never set up or switched off', () => {
    expect(autopilotAdminStatus([])).toBeNull();
    expect(autopilotAdminStatus([{ mode: 'off', paused_at: null }])).toBeNull();
  });
});
