/**
 * Tests for the account-setup gate.
 *
 * WHY THERE ARE TWO STATUSES
 * Signup builds the tenant schema in two halves: four tables inline (about a
 * second) so onboarding can start, and ~87 report tables on a background queue.
 * `core_migration_status` tracks the first, `migration_status` the second. Gating
 * the UI on the wrong one is the whole bug this split exists to fix — reading
 * `migration_status` would park every new user on a spinner for minutes while
 * their account was already perfectly usable.
 *
 * THE FALLBACK IS NOT DECORATION
 * Sessions that logged in before this shipped hold a stored `user_data` with only
 * the old field. Ignoring it would bounce all of them to the setup screen on their
 * next page load, and a payload with neither field must read as "not blocked" —
 * the same fail-open the original check had.
 */

import { describe, expect, it } from "vitest";
import { getSetupStatus, isSetupIncomplete } from "../../core/auth/setupStatus";

describe("getSetupStatus", () => {
  it("prefers the core status when both are present", () => {
    // The state that matters: core done, background half still running.
    expect(
      getSetupStatus({ core_migration_status: 1, migration_status: 0 })
    ).toBe(1);
  });

  it("falls back to migration_status for a pre-split session", () => {
    expect(getSetupStatus({ migration_status: 0 })).toBe(0);
    expect(getSetupStatus({ migration_status: 1 })).toBe(1);
  });

  it("reads a core status of 0 rather than falling through to the old field", () => {
    // A plain truthiness check here would skip a legitimate 0 and fall back to
    // migration_status, letting a user through before their tables exist.
    expect(
      getSetupStatus({ core_migration_status: 0, migration_status: 1 })
    ).toBe(0);
  });

  it("yields NaN when neither field is present", () => {
    expect(getSetupStatus({})).toBeNaN();
    expect(getSetupStatus(null)).toBeNaN();
    expect(getSetupStatus(undefined)).toBeNaN();
  });

  it("coerces string statuses, since localStorage round-trips can produce them", () => {
    expect(getSetupStatus({ core_migration_status: "1" })).toBe(1);
  });
});

describe("isSetupIncomplete", () => {
  it("blocks while provisioning and after a failure", () => {
    expect(isSetupIncomplete({ core_migration_status: 0 })).toBe(true);
    expect(isSetupIncomplete({ core_migration_status: 2 })).toBe(true);
  });

  it("lets a user through once the core tables exist, background half or not", () => {
    expect(
      isSetupIncomplete({ core_migration_status: 1, migration_status: 0 })
    ).toBe(false);
  });

  it("does not block a background-migration failure", () => {
    // migration_status = 2 means the report tables failed. That costs the user
    // data, not access — throwing them back to the setup screen mid-onboarding
    // would be strictly worse than letting them carry on.
    expect(
      isSetupIncomplete({ core_migration_status: 1, migration_status: 2 })
    ).toBe(false);
  });

  it("fails open on a payload carrying neither field", () => {
    expect(isSetupIncomplete({})).toBe(false);
    expect(isSetupIncomplete(null)).toBe(false);
  });

  it("still blocks a pre-split session that never finished", () => {
    expect(isSetupIncomplete({ migration_status: 0 })).toBe(true);
    expect(isSetupIncomplete({ migration_status: 1 })).toBe(false);
  });
});
