/**
 * Tests for onboarding-automation.service — the one place a seller's "run it yourself or
 * automate it?" answer becomes configuration.
 *
 * The cases that matter are the ones where a half-applied answer would be worse than none:
 * a decline that still wrote settings, an acceptance recorded without consent, or bid
 * automation abandoned because a stock rule failed.
 *
 * `mockReset: true` wipes implementations between tests, so every mock is re-installed in
 * beforeEach rather than at module scope.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../repositories/autopilot.repository.js', () => ({
  autopilotRepository: { upsertSettings: vi.fn() },
}));
vi.mock('../../repositories/user.repository.js', () => ({
  userRepository: { findById: vi.fn(), setAutomationChoice: vi.fn() },
}));
vi.mock('../../services/autopilot.service.js', () => ({
  autopilotService: { resolveDb: vi.fn(), enqueueFirstPlan: vi.fn(), bidStats: vi.fn(async () => ({ cpc: 0.8, orderValue: null, cvr: null, orders: 0 })), syncAdminFlag: vi.fn(async () => undefined) },
  defaultBidLimits: (s: { cpc: number | null } | null, l: { minBid: number | null }) => ({ bid_floor: l.minBid ?? 0.02, bid_ceiling: Math.round((s?.cpc ?? 0) * 3 * 100) / 100 }),
  normalizeAsins: (a: unknown[]) => (a as string[]).map((x) => String(x).toUpperCase()).filter((x) => /^[A-Z0-9]{10}$/.test(x)),
}));
vi.mock('../../lib/tenant-db.js', () => ({ getTenantPool: vi.fn() }));
vi.mock('../../utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { onboardingAutomationService, stockExtrasOf, AUTOMATION_CONSENT_VERSION, PROMPT_SNOOZE_SECONDS } from '../../services/onboarding-automation.service.js';
import { autopilotRepository } from '../../repositories/autopilot.repository.js';
import { userRepository } from '../../repositories/user.repository.js';
import { autopilotService } from '../../services/autopilot.service.js';
import { getTenantPool } from '../../lib/tenant-db.js';

const USER = '42';
const MKT  = 'ATVPDKIKX0DER';
const DB   = 'esf_db_abc_test';

/** A complete, valid "automate it" answer. */
function autoInput(over: Record<string, unknown> = {}) {
  return {
    choice: 'auto' as const,
    marketplace_id: MKT,
    accepted_beta_terms: true,
    target_acos: 30,
    bid_floor: 0.2,
    bid_ceiling: 2.5,
    ...over,
  };
}

let queries: string[];

beforeEach(() => {
  queries = [];
  vi.mocked(autopilotService.resolveDb).mockResolvedValue({ dbName: DB });
  vi.mocked(autopilotService.enqueueFirstPlan).mockResolvedValue(undefined as never);
  vi.mocked(autopilotRepository.upsertSettings).mockResolvedValue(undefined as never);
  vi.mocked(userRepository.setAutomationChoice).mockResolvedValue(undefined as never);
  vi.mocked(getTenantPool).mockReturnValue({
    query: vi.fn(async (sql: string) => {
      queries.push(sql.replace(/\s+/g, ' ').trim());
      if (/^\s*SELECT[\s\S]*FROM (master_rule_data|rule_management)/i.test(sql)) return [[], null];
      return [{ insertId: 777 }, null];
    }),
  } as never);
});

describe('manual, "I will do it myself" is a complete answer', () => {
  it('records the choice and configures nothing', async () => {
    const r = await onboardingAutomationService.apply(USER, { choice: 'manual' });

    expect(r).toMatchObject({ choice: 'manual', autopilot_configured: false, stock_rule_id: null });
    expect(autopilotRepository.upsertSettings).not.toHaveBeenCalled();
    expect(autopilotService.enqueueFirstPlan).not.toHaveBeenCalled();
    expect(queries).toEqual([]);
  });

  it('does not record consent against someone who declined', async () => {
    await onboardingAutomationService.apply(USER, { choice: 'manual' });
    expect(userRepository.setAutomationChoice).toHaveBeenCalledWith(USER, 'manual');
  });
});

describe('auto, the guards that run before anything is written', () => {
  it('refuses without the beta terms', async () => {
    await expect(onboardingAutomationService.apply(USER, autoInput({ accepted_beta_terms: false })))
      .rejects.toThrow(/beta terms/i);
    expect(autopilotRepository.upsertSettings).not.toHaveBeenCalled();
  });

  it('refuses without a marketplace', async () => {
    await expect(onboardingAutomationService.apply(USER, autoInput({ marketplace_id: '' })))
      .rejects.toThrow(/marketplace_id/i);
  });

  it('refuses a bid floor below the marketplace minimum, before writing anything', async () => {
    // JPY has no minor unit and a floor well above a US cent — the settings validator is
    // the same one the Autopilot page uses, so onboarding cannot bypass it.
    await expect(onboardingAutomationService.apply(USER, autoInput({
      marketplace_id: 'A1VC38T7YXB528', bid_floor: 0.2, bid_ceiling: 250,
    }))).rejects.toThrow(/at least JPY/i);
    expect(autopilotRepository.upsertSettings).not.toHaveBeenCalled();
    expect(userRepository.setAutomationChoice).not.toHaveBeenCalled();
  });

  it('refuses a ceiling below the floor', async () => {
    await expect(onboardingAutomationService.apply(USER, autoInput({ bid_floor: 2, bid_ceiling: 1 })))
      .rejects.toThrow(/ceiling/i);
  });
});

describe('auto, what it writes', () => {
  it('switches Autopilot on in auto mode unless the seller asked to approve first', async () => {
    // A seller who chose "do it for me" and silently got a mode where nothing reaches Amazon
    // until they approve it was not given what they asked for. "Ask me first" is only ever
    // the seller's own explicit choice.
    await onboardingAutomationService.apply(USER, autoInput());

    const [, mkt, patch] = vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]!;
    expect(mkt).toBe(MKT);
    expect(patch).toMatchObject({ mode: 'auto', target_acos: 30, bid_floor: 0.2, bid_ceiling: 2.5 });
  });

  it('stores the harvesting and negation thresholds the seller gave', async () => {
    await onboardingAutomationService.apply(USER, autoInput({
      harvesting_enabled: true, harvest_min_clicks: 12, harvest_max_acos_multiple: 0.8,
      negation_enabled: true, negation_min_clicks_no_sale: 25, negation_match_type: 'NEGATIVE_PHRASE',
    }));

    expect(vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]![2]).toMatchObject({
      harvest_min_clicks: 12,
      harvest_max_acos_multiple: 0.8,
      negation_min_clicks_no_sale: 25,
      negation_match_type: 'NEGATIVE_PHRASE',
    });
  });

  it('leaves unstated thresholds null so the planner keeps its own defaults', async () => {
    await onboardingAutomationService.apply(USER, autoInput());
    expect(vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]![2]).toMatchObject({
      harvest_min_clicks: null,
      negation_match_type: null,
    });
  });

  it('records the consent version, not just that consent happened', async () => {
    await onboardingAutomationService.apply(USER, autoInput());
    expect(userRepository.setAutomationChoice).toHaveBeenCalledWith(
      USER, 'auto', { version: AUTOMATION_CONSENT_VERSION },
    );
  });

  it('asks for the first plan straight away', async () => {
    await onboardingAutomationService.apply(USER, autoInput());
    expect(autopilotService.enqueueFirstPlan).toHaveBeenCalledWith(USER, DB);
  });
});

describe('auto, the stock rule', () => {
  it('is not created unless asked for', async () => {
    const r = await onboardingAutomationService.apply(USER, autoInput());
    expect(r.stock_rule_id).toBeNull();
    expect(queries.some((q) => /^(INSERT|UPDATE)/i.test(q))).toBe(false);
  });

  it('creates a master and its products sub-rule', async () => {
    const r = await onboardingAutomationService.apply(USER, autoInput({
      stock_rules_enabled: true, stock_pause_below_days: 10, stock_resume_at_days: 20,
    }));
    expect(r.stock_rule_id).toBe(777);
    expect(queries.some((q) => /INSERT INTO master_rule_data/i.test(q))).toBe(true);
    expect(queries.some((q) => /INSERT INTO rule_management/i.test(q))).toBe(true);
  });

  /** A tenant holding these stock rules (one 'products' sub-rule each, all products). */
  const withRules = (rules: Array<{ id: number; name: string; rule_status: string; pause: number; resume: number }>) => {
    const calls: Array<{ sql: string; args: unknown[] }> = [];
    vi.mocked(getTenantPool).mockReturnValue({
      query: vi.fn(async (sql: string, args: unknown[] = []) => {
        const q = sql.replace(/\s+/g, ' ').trim();
        queries.push(q);
        calls.push({ sql: q, args });
        if (/^SELECT[\s\S]*FROM master_rule_data/i.test(q)) return [rules.map(({ id, name, rule_status }) => ({ id, name, rule_status })), null];
        if (/^SELECT[\s\S]*FROM rule_management/i.test(q)) {
          return [rules.map((r) => ({
            master_rule_id: r.id, rule_type: 'products', campaign_list: '{}', asin_included: '[]', filtered_by: '{}',
            criteria: JSON.stringify([{ attribute: 'days_of_stock', operator: '<', value: r.pause }]),
            negative_criteria: JSON.stringify([{ attribute: 'days_of_stock', operator: '>=', value: r.resume }]),
          })), null];
        }
        return [{ insertId: 999 }, null];
      }),
    } as never);
    return calls;
  };

  it('updates its own rule in place rather than creating a second one (levels typed again are kept)', async () => {
    // Answering the prompt twice must not leave two rules pausing the same products on
    // different thresholds, and must not ignore the new levels either (THI THU HA CAN).
    const calls = withRules([{ id: 55, name: 'Stock guard (by Bid Bison AI)', rule_status: 'ACTIVE', pause: 14, resume: 17 }]);

    const r = await onboardingAutomationService.apply(USER, autoInput({
      stock_rules_enabled: true, stock_pause_below_days: 7, stock_resume_at_days: 10,
    }));
    expect(r.stock_rule_id).toBe(55);
    expect(queries.some((q) => /INSERT INTO/i.test(q))).toBe(false);
    const upd = calls.find((c) => /^UPDATE rule_management SET criteria/i.test(c.sql))!;
    expect(JSON.parse(String(upd.args[0]))).toEqual([{ attribute: 'days_of_stock', operator: '<', value: 7 }]);
    expect(JSON.parse(String(upd.args[1]))).toEqual([{ attribute: 'days_of_stock', operator: '>=', value: 10 }]);
    expect(upd.args[3]).toBe(55);
  });

  it('switching stock rules off turns off only its own rule', async () => {
    const calls = withRules([
      { id: 55, name: 'Stock guard (by Bid Bison AI)', rule_status: 'ACTIVE', pause: 14, resume: 17 },
      { id: 60, name: 'My rule', rule_status: 'ACTIVE', pause: 5, resume: 10 },
    ]);
    await onboardingAutomationService.apply(USER, autoInput({ stock_rules_enabled: false }));
    const off = calls.filter((c) => /^UPDATE master_rule_data SET rule_status = 'INACTIVE'/i.test(c.sql));
    expect(off.map((c) => c.args[1])).toEqual([55]);
  });

  it("uses the seller's own rule for every product and says so, instead of adding one beside it", async () => {
    withRules([{ id: 60, name: 'My rule', rule_status: 'ACTIVE', pause: 5, resume: 10 }]);
    const r = await onboardingAutomationService.apply(USER, autoInput({ stock_rules_enabled: true }));
    expect(r.stock_rule_id).toBe(60);
    expect(queries.some((q) => /^(INSERT|UPDATE)/i.test(q))).toBe(false);
    expect(r.warnings.join(' ')).toMatch(/My rule/);
  });

  it('refuses a back-on level at or under the pause level', async () => {
    withRules([]);
    const r = await onboardingAutomationService.apply(USER, autoInput({
      stock_rules_enabled: true, stock_pause_below_days: 10, stock_resume_at_days: 10,
    }));
    expect(r.stock_rule_id).toBeNull();
    expect(queries.some((q) => /^INSERT/i.test(q))).toBe(false);
  });

  it('keeps bid automation when the stock rule fails, and says so', async () => {
    // Three things were asked for. Failing all of them because one table misbehaved is a
    // worse answer than delivering two and reporting the third.
    vi.mocked(getTenantPool).mockReturnValue({
      query: vi.fn(async () => { throw new Error('ER_NO_SUCH_TABLE'); }),
    } as never);

    const r = await onboardingAutomationService.apply(USER, autoInput({ stock_rules_enabled: true }));
    expect(r.autopilot_configured).toBe(true);
    expect(r.stock_rule_id).toBeNull();
    expect(r.warnings.join(' ')).toMatch(/stock rule/i);
    expect(userRepository.setAutomationChoice).toHaveBeenCalled();
  });
});

describe('needsPrompt', () => {
  it('is true only for an account that has never been asked', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ user_type: 3, parent: 0, automation_prompted_at: null } as never);
    expect(await onboardingAutomationService.needsPrompt(USER)).toBe(true);

    vi.mocked(userRepository.findById).mockResolvedValue({ user_type: 3, parent: 0, automation_prompted_at: 1_700_000_000 } as never);
    expect(await onboardingAutomationService.needsPrompt(USER)).toBe(false);
  });

  // PageIndex is the shell for admins and agencies too, so without this an admin opening
  // Manage Users would be asked to set a target ACoS for campaigns they do not have.
  it('never asks an admin or an agency', async () => {
    for (const user_type of [1, 2]) {
      vi.mocked(userRepository.findById).mockResolvedValue({ user_type, automation_prompted_at: null } as never);
      expect(await onboardingAutomationService.needsPrompt(USER), `user_type ${user_type}`).toBe(false);
    }
  });

  it('asks a seller and an organisation', async () => {
    for (const user_type of [3, 4]) {
      vi.mocked(userRepository.findById).mockResolvedValue({ user_type, parent: 0, automation_prompted_at: null } as never);
      expect(await onboardingAutomationService.needsPrompt(USER), `user_type ${user_type}`).toBe(true);
    }
  });

  // An agency's client is a seller by type, but their automation is the agency's decision —
  // two things configuring the same campaigns is the outcome being avoided.
  it('never asks a client an agency manages', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue({ user_type: 3, parent: 17, automation_prompted_at: null } as never);
    expect(await onboardingAutomationService.needsPrompt(USER)).toBe(false);
  });

  // Closing without answering is not a decision — but asking again on the very next page
  // someone opens is how a dialog teaches people to dismiss it unread.
  it('stays away for 24 hours after the prompt is dismissed', async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.mocked(userRepository.findById).mockResolvedValue({
      user_type: 3, parent: 0, automation_prompted_at: null,
      automation_prompt_snoozed_at: now - 60,
    } as never);
    expect(await onboardingAutomationService.needsPrompt(USER)).toBe(false);
  });

  it('asks again once the snooze has expired', async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.mocked(userRepository.findById).mockResolvedValue({
      user_type: 3, parent: 0, automation_prompted_at: null,
      automation_prompt_snoozed_at: now - PROMPT_SNOOZE_SECONDS - 1,
    } as never);
    expect(await onboardingAutomationService.needsPrompt(USER)).toBe(true);
  });

  it('an ANSWER outranks a snooze, it never comes back', async () => {
    const now = Math.floor(Date.now() / 1000);
    vi.mocked(userRepository.findById).mockResolvedValue({
      user_type: 3, parent: 0, automation_prompted_at: now - 10_000_000,
      automation_prompt_snoozed_at: now - 10_000_000,
    } as never);
    expect(await onboardingAutomationService.needsPrompt(USER)).toBe(false);
  });

  it('is false for an unknown user rather than throwing', async () => {
    vi.mocked(userRepository.findById).mockResolvedValue(undefined as never);
    expect(await onboardingAutomationService.needsPrompt(USER)).toBe(false);
  });
});


describe('auto, the Autopilot setup dialog', () => {
  it('uses "Ask me first" only when the seller picked it', async () => {
    await onboardingAutomationService.apply(USER, autoInput({ mode: 'suggest' }));
    expect(vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]![2]).toMatchObject({ mode: 'suggest' });
  });

  it("lets the AI set blank bid limits from the marketplace minimum and the account own clicks", async () => {
    await onboardingAutomationService.apply(USER, autoInput({ bid_floor: null, bid_ceiling: null }));
    const patch = vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]![2] as Record<string, number>;
    expect(patch['bid_floor']).toBeGreaterThan(0);
    expect(patch['bid_ceiling']).toBeGreaterThan(patch['bid_floor']!);
  });

  it('keeps limits the seller typed', async () => {
    await onboardingAutomationService.apply(USER, autoInput({ bid_floor: 0.3, bid_ceiling: 1.75 }));
    expect(vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]![2]).toMatchObject({ bid_floor: 0.3, bid_ceiling: 1.75 });
  });

  it('stores the monthly budget and the chosen products', async () => {
    await onboardingAutomationService.apply(USER, autoInput({ monthly_budget_cap: 3000, included_asins: ['b0c1234567'] }));
    expect(vi.mocked(autopilotRepository.upsertSettings).mock.calls[0]![2]).toMatchObject({
      monthly_budget_cap: 3000, included_asins: ['B0C1234567'],
    });
  });

  it('refuses a zero budget and ASINs that are not ASINs, before writing anything', async () => {
    await expect(onboardingAutomationService.apply(USER, autoInput({ monthly_budget_cap: 0 }))).rejects.toThrow(/budget/);
    await expect(onboardingAutomationService.apply(USER, autoInput({ included_asins: ['nope'] }))).rejects.toThrow(/ASIN/);
    expect(autopilotRepository.upsertSettings).not.toHaveBeenCalled();
  });
});

describe("stockExtrasOf", () => {
  it("leaves out what the request does not say", () => {
    expect(stockExtrasOf({})).toEqual({});
  });

  it("turns a limited scope into a campaign map and a clean ASIN list", () => {
    const out = stockExtrasOf({
      stock_action: "cap",
      stock_scope: "some",
      stock_campaigns: [{ id: "123", name: "Camp A" }, { id: "bad id" }, { id: "456" }],
      stock_asins: ["b0abcdef12", "B0ABCDEF12", "nope"],
      stock_bands: [{ min_days: 0, max_days: 14, bid_pct: 50 }],
    });
    expect(out.action).toBe("cap");
    expect(out.scope?.campaigns).toEqual({ "123": "Camp A", "456": "456" });
    expect(out.scope?.asins).toEqual(["B0ABCDEF12"]);
    expect(out.bands).toHaveLength(1);
  });

  it("clears the scope for every product", () => {
    expect(stockExtrasOf({ stock_scope: "all", stock_campaigns: [{ id: "1" }] }).scope).toEqual({ campaigns: {}, asins: [] });
  });
});
