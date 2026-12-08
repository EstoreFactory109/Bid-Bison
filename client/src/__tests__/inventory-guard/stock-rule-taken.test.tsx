/// <reference types="@testing-library/jest-dom" />
/**
 * One stock rule per product: the form says which products other rules already watch, greys
 * them out, starts a new rule limited (never "every product" beside another rule) and blocks
 * a new rule when another one watches every product.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

const api = vi.fn();
vi.mock("../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api(...a) }));
vi.mock("../../config", () => ({ DisplayNotification: vi.fn() }));

Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: (query: string) => ({
    matches: false, media: query, onchange: null,
    addListener: () => {}, removeListener: () => {}, addEventListener: () => {}, removeEventListener: () => {}, dispatchEvent: () => false,
  }),
});

import StockRuleModal from "../../modules/pages/inventory-guard/lib/stock-rule-modal";
import { takenLabels, takenWarning } from "../../modules/pages/inventory-guard/lib/stock-rule-fields";

const some = { all_rules: [], asins: { B1: [{ id: 5, name: "Low stock" }], B2: [{ id: 5, name: "Low stock" }] }, campaigns: { C1: [{ id: 5, name: "Low stock" }] } };
const everything = { all_rules: [{ id: 7, name: "All products", rule_status: "ACTIVE" }], asins: {}, campaigns: {} };

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("taken text", () => {
  it("names the rule and what is greyed out, without em dashes", () => {
    expect(takenWarning(null)).toBeNull();
    expect(takenWarning({ all_rules: [], asins: {}, campaigns: {} })).toBeNull();
    expect(takenWarning(some)).toBe('2 products are already in the stock rule "Low stock". A product can be in only one stock rule, so those are greyed out below.');
    expect(takenWarning({ ...everything, all_rules: [{ id: 7, name: "All products", rule_status: "INACTIVE" }] }))
      .toBe('The stock rule "All products" (it is off) already watches every product. A product can be in only one stock rule, so edit that rule instead of adding another.');
    expect(takenLabels(some.asins)).toEqual({ B1: 'In stock rule "Low stock"', B2: 'In stock rule "Low stock"' });
    expect(takenWarning(some)).not.toContain("\u2014");
  });
});

const open = (taken: unknown) => {
  api.mockImplementation(async (url: string) =>
    url.startsWith("rule-management/stock-rule-taken") ? { status: true, data: { data: taken } } : { status: false });
  render(
    <StockRuleModal show rule={null} onHide={() => {}} campaignList={[{ campaign_id: "C1", campaign_name: "Camp 1" }]}
      advertisedAsinList={[{ asin: "B1" }, { asin: "B9" }]} asinListFailed={false} marketplaceId="M1" marketplaceName="UK" />,
  );
};

describe("new stock rule", () => {
  it("warns, starts limited, and cannot pick every product", async () => {
    open(some);
    expect(await screen.findByText(/2 products are already in the stock rule "Low stock"/)).toBeInTheDocument();
    expect(api).toHaveBeenCalledWith("rule-management/stock-rule-taken?marketplace_id=M1", "get", null, true);
    await waitFor(() => expect(screen.getByRole("radio", { name: /Only these campaigns or ASINs/ })).toBeChecked());
    expect(screen.getByRole("radio", { name: /Every product in this marketplace/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Create rule" })).toBeEnabled();
  });

  it("another rule on every product: says so and Create is off", async () => {
    open(everything);
    expect(await screen.findByText(/already watches every product/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Create rule" })).toBeDisabled();
  });

  it("nothing else: no warning, every product is the default", async () => {
    open({ all_rules: [], asins: {}, campaigns: {} });
    await waitFor(() => expect(api).toHaveBeenCalled());
    expect(screen.queryByText(/only one stock rule/)).not.toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /Every product in this marketplace/ })).toBeChecked();
  });
});

describe("editing a rule on every product", () => {
  it("can go back to every product after trying 'some' (reviewer finding)", async () => {
    api.mockImplementation(async (url: string) =>
      url.startsWith("rule-management/stock-rule-taken") ? { status: true, data: { data: some } } : { status: false });
    const rule = { id: 3, name: "All", rule_mode: "auto-run", sub_rule_list: [{ rule_type: "products", campaign_list: "{}", asin_included: "[]",
      criteria: JSON.stringify([{ attribute: "days_of_stock", operator: "<", value: 7 }]), negative_criteria: "[]", filtered_by: "{}" }] };
    render(
      <StockRuleModal show rule={rule} onHide={() => {}} campaignList={[{ campaign_id: "C1", campaign_name: "Camp 1" }]}
        advertisedAsinList={[{ asin: "B1" }]} asinListFailed={false} marketplaceId="M1" marketplaceName="UK" />,
    );
    await waitFor(() => expect(api).toHaveBeenCalledWith("rule-management/stock-rule-taken?marketplace_id=M1&except_id=3", "get", null, true));
    const all = screen.getByRole("radio", { name: /Every product in this marketplace/ });
    expect(all).toBeChecked();
    screen.getByRole("radio", { name: /Only these campaigns or ASINs/ }).click();
    await waitFor(() => expect(all).not.toBeChecked());
    expect(all).toBeEnabled();
  });
});
