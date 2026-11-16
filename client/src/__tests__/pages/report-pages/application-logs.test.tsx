/** Central log and System error log: the exact requests for first load, page 2 and page size. */
import { act, cleanup, fireEvent, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TODAY, fakeApiAnswer, flush, parseUrl, renderWithContext, signInSeller, stubMatchMedia } from "./harness";

const api = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock("../../../apis/make-api-call", () => ({ MakeApiCall: (...a: unknown[]) => api.call(...a) }));
vi.mock("../../../component/esf-table", async () => ({ default: (await import("./harness")).FakeTable }));
vi.mock("../../../component/esf-table/lib/pagination", async () => ({ default: (await import("./harness")).FakePagination }));

import CentralLog from "../../../modules/pages/application-logs/central-log";
import SystemErrorLog from "../../../modules/pages/application-logs/system-error-log";

const listCalls = (path: string) =>
  api.call.mock.calls.map((c) => parseUrl(String(c[0]))).filter((r) => r.path === path).map((r) => r.params);

const click = async (label: string) => {
  await act(async () => fireEvent.click(screen.getByText(label)));
  await flush();
};

const cases = [
  {
    name: "Central log",
    ui: () => <CentralLog />,
    path: "user/central-log-system",
    first: { page: "1", "per-page": "10", start_date: "2026-10-17", end_date: "2026-11-16" },
  },
  {
    name: "System error log",
    ui: () => <SystemErrorLog />,
    path: "user/system-error-log",
    first: { page: "1", "per-page": "10" },
  },
];

for (const c of cases) {
  describe(`${c.name} requests`, { timeout: 30_000 }, () => {
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"] });
      vi.setSystemTime(TODAY);
      stubMatchMedia();
      api.call.mockImplementation(fakeApiAnswer);
      signInSeller();
    });
    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });

    it("first load, page 2, page size", async () => {
      await renderWithContext(c.ui());
      expect(listCalls(c.path)).toEqual([c.first]);
      await click("go-page-2");
      expect(listCalls(c.path).at(-1)).toEqual({ ...c.first, page: "2" });
      await click("per-page-25");
      expect(listCalls(c.path).at(-1)).toEqual({ ...c.first, "per-page": "25" });
    });
  });
}
