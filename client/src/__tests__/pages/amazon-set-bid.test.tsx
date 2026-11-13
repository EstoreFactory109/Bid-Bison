/// <reference types="@testing-library/jest-dom" />
/**
 * "Set by Amazon" bid cell (Keyword Report, Product & Audience Targeting): an SD ad group
 * with an Amazon cost control rule has its bid set by Amazon, so the cell is read-only.
 */
import React from "react";
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import AmazonSetBid, {
  AMAZON_SET_BID_TIP,
  amazonSetBidSkippedNote,
  isAmazonSetBid,
} from "../../component/amazon-set-bid/amazon-set-bid";

afterEach(() => cleanup());

describe("AmazonSetBid", () => {
  it("shows 'Set by Amazon' with the goal CPC when known", () => {
    render(<AmazonSetBid goalCpc={0.15} currency="£" />);
    expect(screen.getByText("Set by Amazon")).toBeInTheDocument();
    expect(screen.getByTestId("amazon-set-bid")).toHaveTextContent("goal CPC £0.15");
  });

  it("omits the goal when it is not known", () => {
    render(<AmazonSetBid goalCpc={null} currency="£" />);
    expect(screen.getByTestId("amazon-set-bid")).not.toHaveTextContent("goal CPC");
  });

  it("has no em dashes in what the seller reads", () => {
    expect(AMAZON_SET_BID_TIP).not.toContain("—");
    expect(amazonSetBidSkippedNote(2)).not.toContain("—");
  });
});

describe("isAmazonSetBid / amazonSetBidSkippedNote", () => {
  it("reads the backend flag", () => {
    expect(isAmazonSetBid({ amazon_controls_bid: 1 })).toBe(true);
    expect(isAmazonSetBid({ amazon_controls_bid: "1" })).toBe(true);
    expect(isAmazonSetBid({ amazon_controls_bid: 0 })).toBe(false);
    expect(isAmazonSetBid({})).toBe(false);
  });

  it("words the note for one and many rows", () => {
    expect(amazonSetBidSkippedNote(1)).toBe("1 selected row is left out: Amazon sets its bid (cost control rule).");
    expect(amazonSetBidSkippedNote(3)).toBe("3 selected rows are left out: Amazon sets their bids (cost control rule).");
  });
});
