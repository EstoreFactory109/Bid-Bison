/**
 * Portfolio budget update failure (/portfolio). The list used to run
 * Object.entries(response.data) on a failed MakeApiCall, which has no `data`,
 * so it threw and the user never saw why the update failed.
 */
import { describe, expect, it } from "vitest";
import { budgetErrorMessage } from "../../modules/pages/portfolio/portfolio-list/lib/budget-error";

describe("budgetErrorMessage", () => {
  it("uses the API message when the failure has no data, without throwing", () => {
    expect(() => budgetErrorMessage({ status: false, message: "Budget too low" })).not.toThrow();
    expect(budgetErrorMessage({ status: false, message: "Budget too low" })).toBe("Budget too low");
  });

  it("falls back to a plain message when there is nothing to show", () => {
    expect(budgetErrorMessage({ status: false })).toBe("Failed to update the portfolio budget");
    expect(budgetErrorMessage(undefined)).toBe("Failed to update the portfolio budget");
    expect(budgetErrorMessage(null)).toBe("Failed to update the portfolio budget");
  });

  it("prefers the first field error when one is present", () => {
    expect(budgetErrorMessage({ status: false, data: { amount: "Amount must be positive" }, message: "Bad request" })).toBe(
      "Amount must be positive",
    );
  });
});
