/** History: a slow answer to an older request never fills the list after a newer one. */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { fakeApiAnswer, flush, renderWithContext, signInSeller, stubMatchMedia } from "./harness";

const api = vi.hoisted(() => ({ call: vi.fn(), get: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../core/api/httpClient", () => ({ httpClient: { get: api.get, post: api.get } }));

import History from "../../../modules/pages/history/history";

beforeEach(() => {
  stubMatchMedia();
  api.call.mockImplementation(fakeApiAnswer);
  signInSeller();
});
afterEach(() => cleanup());

it("ignores the older answer when it lands after the newer one", async () => {
  let releaseFirst: (v: unknown) => void = () => {};
  const empty = { status: true, data: { data: { items: [], has_more: false, currency: "$" } } };
  api.get.mockImplementation((path: string, params: any) => {
    if (path === "history" && !params?.q) return new Promise((r) => { releaseFirst = r; });
    if (path === "history") return Promise.resolve(empty);
    return Promise.resolve({ status: true, data: { data: { items: [], has_active_strategy: false } } });
  });
  await renderWithContext(<History />);
  const box = screen.getByPlaceholderText("Find a keyword or campaign");
  await act(async () => fireEvent.change(box, { target: { value: "shoes" } }));
  await act(async () => { await new Promise((r) => setTimeout(r, 500)); });
  await flush();
  expect(api.get.mock.calls.filter((c) => c[0] === "history" && c[1]?.q === "shoes")).toHaveLength(1);

  // The first (unsearched) request answers last, with nothing: had it been used, the page
  // would go on to ask for the account's activity (the empty plain view).
  await act(async () => releaseFirst(empty));
  await flush();
  expect(api.get.mock.calls.some((c) => c[0] === "history/activity")).toBe(false);
});
