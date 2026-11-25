/**
 * What switching Autopilot on asks for, shared by the Autopilot setup dialog
 * (modules/pages/autopilot/lib/setup-modal.tsx) and the server's
 * POST onboarding/automation. One shape, so the dialog cannot send something the server
 * does not understand.
 *
 * UNITS: target ACoS is a PERCENT (30 means 30%). Bid floor, ceiling and the monthly budget
 * are in the MARKETPLACE'S own currency; nothing converts them. Days of stock are days of
 * cover, not units in hand.
 */

export const AUTOMATION_DISCLAIMER =
  "Autopilot, automated keyword harvesting and stock rules are currently in beta. " +
  "They act on your live campaigns, and the AI can make mistakes. You can switch any of " +
  "them off at any time from the Automation menu.";

export interface AutomationFormValue {
  choice: "auto" | "manual";
  /** "auto" changes bids itself; "suggest" waits for the seller's OK on every plan. */
  mode: "auto" | "suggest";
  accepted_beta_terms: boolean;
  target_acos: number | null;
  /** Null = let the AI set it (marketplace minimum / 3× average click cost). */
  bid_floor: number | null;
  bid_ceiling: number | null;
  monthly_budget_cap: number | null;
  /** Empty = every product. */
  included_asins: string[];
  harvesting_enabled: boolean;
  harvest_min_clicks: number | null;
  harvest_max_acos_multiple: number | null;
  negation_enabled: boolean;
  negation_min_clicks_no_sale: number | null;
  negation_match_type: "NEGATIVE_EXACT" | "NEGATIVE_PHRASE";
  stock_rules_enabled: boolean;
  stock_pause_below_days: number | null;
  stock_resume_at_days: number | null;
}

export const emptyAutomationValue = (): AutomationFormValue => ({
  choice: "auto",
  mode: "suggest",
  accepted_beta_terms: false,
  target_acos: null,
  bid_floor: null,
  bid_ceiling: null,
  monthly_budget_cap: null,
  included_asins: [],
  harvesting_enabled: true,
  harvest_min_clicks: 10,
  harvest_max_acos_multiple: 1,
  negation_enabled: true,
  negation_min_clicks_no_sale: 15,
  negation_match_type: "NEGATIVE_EXACT",
  stock_rules_enabled: true,
  // New stock rules: pause under 7 days of cover, back on at 10 (bids already lowered to 75%
  // of the bid under 30 days and 50% under 14, set by the server).
  stock_pause_below_days: 7,
  stock_resume_at_days: 10,
});
