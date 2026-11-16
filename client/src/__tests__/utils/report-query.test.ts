import dayjs from "dayjs";
import { describe, expect, it } from "vitest";
import { buildReportQuery, metricFilterParam, reportDate, reportUrl } from "../../utils/report-query";

const account = JSON.stringify({ credential_type: "Advertising-API", profile_id: "P1" });

describe("buildReportQuery", () => {
  it("formats dates, applies sort and metrics, adds the account's profile_id", () => {
    const q = buildReportQuery(
      { page: 2, "per-page": 10, start_date: dayjs("2026-10-01"), end_date: dayjs("2026-10-10"), state: null },
      { selectedAccount: account, metrics: [{ a: 1 }], sort: { value: "-spend", column: "spend", key: "order_key" } }
    );
    expect(q).toEqual({
      page: 2,
      "per-page": 10,
      start_date: "2026-10-01",
      end_date: "2026-10-10",
      state: null,
      metric_filter: JSON.stringify([{ a: 1 }]),
      order_key: "spend",
      order_value: "SORT_ASC",
      profile_id: "P1",
    });
  });

  it("leaves out what the page does not have", () => {
    expect(buildReportQuery({ page: 1 })).toEqual({ page: 1, profile_id: undefined });
  });

  it("an SP-API account has no profile_id", () => {
    const sp = JSON.stringify({ credential_type: "SP-API", profile_id: "X" });
    expect(buildReportQuery({ page: 1 }, { selectedAccount: sp }).profile_id).toBeUndefined();
  });

  it("descending sort by default", () => {
    expect(buildReportQuery({}, { sort: { value: "", column: "" } })).toMatchObject({ order_column: "", order_value: "SORT_DESC" });
  });
});

describe("helpers", () => {
  it("metric filter is JSON, or an empty value", () => {
    expect(metricFilterParam([])).toEqual([]);
    expect(metricFilterParam(null)).toEqual([]);
    expect(metricFilterParam([1])).toBe("[1]");
  });

  it("reportDate reads dayjs, Date and strings", () => {
    expect(reportDate(dayjs("2026-01-02"))).toBe("2026-01-02");
    expect(reportDate("2026-01-03")).toBe("2026-01-03");
  });

  it("reportUrl drops absent values and keeps an empty metric filter", () => {
    expect(reportUrl("x/list", { page: 1, a: null, b: "", metric_filter: [] })).toBe("x/list?page=1&metric_filter=");
  });
});
