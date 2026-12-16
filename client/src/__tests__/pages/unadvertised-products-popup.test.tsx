/// <reference types="@testing-library/jest-dom" />
/**
 * "Products with stock but no campaign" panel: it belongs to one account. Going back to the
 * admin screens closes it, and another account never shows the first account's list (That
 * Mouse's list showed over Manage Users and then on KultureGames' Dashboard, Dec 2026). Each
 * product shows its days of cover, and the panel says when the stock was read.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";

const makeApiCall = vi.fn();
vi.mock("../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => makeApiCall(...a) }));

import { GlobalContext } from "../../commonContext";
import UnadvertisedProductsModal, { coverText } from "../../component/unadvertised-products/unadvertised-products-modal";

const ctxFor = (userId: number, userType = "3") => ({
  data: {
    user_type: userType,
    user_data: JSON.stringify({ id: userId }),
    selected_account: JSON.stringify({ marketplace_id: "A1F83G8C2ARO7P", value: `p${userId}` }),
  },
});
const answer = (title: string) => ({
  status: true,
  data: { data: { count: 1, stock_as_of: "2026-12-14T09:05:00.000Z", products: [{ asin: "B0" + title, sku: null, title, image: null, stock: 6, days_of_cover: 12 }] } },
});
const draw = (ctx: unknown) => (
  <MemoryRouter initialEntries={["/dashboard"]}>
    <GlobalContext.Provider value={ctx as never}><UnadvertisedProductsModal /></GlobalContext.Provider>
  </MemoryRouter>
);

beforeEach(() => { vi.clearAllMocks(); localStorage.clear(); sessionStorage.clear(); });
afterEach(cleanup);

describe("stock but no campaign panel", () => {
  it("closes when staff go back to the admin screens and never shows one account's list on another", async () => {
    makeApiCall.mockResolvedValueOnce(answer("Mouse product"));
    const view = render(draw(ctxFor(645)));
    await screen.findByText("Mouse product");
    expect(screen.getByText("12 days of cover")).toBeInTheDocument();
    expect(screen.getByText(/Stock as of Dec 14, 2026/)).toBeInTheDocument();

    // Back arrow: the session is the admin's again.
    view.rerender(draw(ctxFor(1, "1")));
    expect(screen.queryByText("Mouse product")).not.toBeInTheDocument();

    // Another customer: the list is read again for that account, the old one never shows.
    let resolve: (v: unknown) => void = () => {};
    makeApiCall.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    view.rerender(draw(ctxFor(385)));
    expect(screen.queryByText("Mouse product")).not.toBeInTheDocument();
    await act(async () => { resolve(answer("Kulture product")); });
    await screen.findByText("Kulture product");
    expect(screen.queryByText("Mouse product")).not.toBeInTheDocument();
    expect(makeApiCall).toHaveBeenCalledTimes(2);
  });

  it("an answer still on its way when the account changes is dropped", async () => {
    let resolve: (v: unknown) => void = () => {};
    makeApiCall.mockReturnValueOnce(new Promise((r) => { resolve = r; }));
    const view = render(draw(ctxFor(645)));
    makeApiCall.mockResolvedValueOnce({ status: true, data: { data: { count: 0, products: [] } } });
    view.rerender(draw(ctxFor(385)));
    await act(async () => { resolve(answer("Mouse product")); });
    expect(screen.queryByText("Mouse product")).not.toBeInTheDocument();
  });

  it("words the cover", () => {
    const p = { asin: "B0", sku: null, title: null, image: null, stock: 2 };
    expect(coverText({ ...p, days_of_cover: 3, low_stock: true })).toBe("Low stock: 3 days of cover");
    expect(coverText({ ...p, days_of_cover: 1 })).toBe("1 day of cover");
    expect(coverText({ ...p, days_of_cover: null, no_recent_sales: true })).toBe("No sales in 30 days");
    expect(coverText({ ...p, days_of_cover: null })).toBe("Days of cover not known yet (too few sales)");
  });
});
