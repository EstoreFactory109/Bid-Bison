/// <reference types="@testing-library/jest-dom" />
/**
 * Create / update portfolio modal (/portfolio).
 *
 * The date pickers used to call setPortfolioDataValue with an object as the key,
 * so the picked dates were dropped and the defaults were always submitted.
 * Ant Design's DatePicker and Select are swapped for native inputs so the test
 * drives the component's own onChange handlers without the popup machinery.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import dayjs from "dayjs";

const makeApiCall = vi.fn();
const notify = vi.fn();

vi.mock("../../apis/make-api-call", () => ({
  MakeApiCall: (...a: unknown[]) => makeApiCall(...a),
}));

vi.mock("../../config", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../config")>()),
  DisplayNotification: (...a: unknown[]) => notify(...a),
}));

vi.mock("antd", async (importOriginal) => {
  const actual = await importOriginal<typeof import("antd")>();
  const DatePicker = ({ value, onChange }: { value?: dayjs.Dayjs; onChange: (d: dayjs.Dayjs | null) => void }) => (
    <input
      data-testid="date-picker"
      value={value?.isValid() ? value.format("YYYY-MM-DD") : ""}
      onChange={(e) => onChange(e.target.value ? dayjs(e.target.value) : null)}
    />
  );
  const Select = ({
    value,
    onChange,
    options,
  }: {
    value?: string;
    onChange: (v: string) => void;
    options: { label: string; value: string }[];
  }) => (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value)}>
      <option value="" />
      {options.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </select>
  );
  return { ...actual, DatePicker, Select };
});

import CreatePortfolio from "../../modules/pages/portfolio/portfolio-list/lib/create-portfolio";

const renderModal = (props: Record<string, unknown> = {}) => {
  const onHide = vi.fn();
  const onSaved = vi.fn();
  render(<CreatePortfolio show onHide={onHide} onSaved={onSaved} data={{}} marketplace_id="ATVPDKIKX0DER" {...props} />);
  return { onHide, onSaved };
};

const amountInput = () => screen.getByText("Amount").parentElement!.querySelector("input") as HTMLInputElement;

const fillRequired = () => {
  fireEvent.change(screen.getByText("Portfolio Name").parentElement!.querySelector("input")!, {
    target: { value: "Summer" },
  });
  const [state, policy] = screen.getAllByRole("combobox");
  fireEvent.change(state!, { target: { value: "ENABLED" } });
  fireEvent.change(policy!, { target: { value: "DATE_RANGE" } });
};

const submit = async () => {
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: /submit/i }));
  });
};

beforeEach(() => {
  makeApiCall.mockResolvedValue({ status: true, message: "Portfolio created" });
});
afterEach(cleanup);

describe("CreatePortfolio", () => {
  it("submits the start and end dates the user picked", async () => {
    renderModal();
    fillRequired();
    const [start, end] = screen.getAllByTestId("date-picker");
    fireEvent.change(start!, { target: { value: "2026-12-01" } });
    fireEvent.change(end!, { target: { value: "2027-01-15" } });
    await submit();

    expect(makeApiCall).toHaveBeenCalledTimes(1);
    const [url, method, body] = makeApiCall.mock.calls[0]!;
    expect(url).toBe("advertising/create-portfolio");
    expect(method).toBe("post");
    expect(body).toMatchObject({
      name: "Summer",
      state: "ENABLED",
      policy: "DATE_RANGE",
      start_date: "2026-12-01",
      end_date: "2027-01-15",
      marketplace_id: "ATVPDKIKX0DER",
    });
  });

  it("keeps the amount controlled: empty from the start, then what was typed", async () => {
    renderModal();
    expect(amountInput().value).toBe("");
    fillRequired();
    await submit();
    expect(makeApiCall.mock.calls[0]![2]).toMatchObject({ amount: "" });

    fireEvent.change(amountInput(), { target: { value: "250" } });
    expect(amountInput().value).toBe("250");
    await submit();
    expect(makeApiCall.mock.calls[1]![2]).toMatchObject({ amount: "250" });
  });

  it("an edit without a saved amount still submits an empty amount", async () => {
    renderModal({
      data: { portfolioId: "77", name: "Old", state: "PAUSED", budget: { policy: "NO_CAP", startDate: "2026-11-01" } },
    });
    expect(amountInput().value).toBe("");
    await submit();
    const [url, method, body] = makeApiCall.mock.calls[0]!;
    expect(url).toBe("/advertising/update-portfolio");
    expect(method).toBe("put");
    expect(body).toMatchObject({ name: "Old", amount: "", start_date: "2026-11-01" });
  });

  it("on success closes the modal and asks the list to reload", async () => {
    const { onHide, onSaved } = renderModal();
    fillRequired();
    await submit();
    expect(onHide).toHaveBeenCalledTimes(1);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(notify).toHaveBeenCalledWith("success", "Success", "Portfolio created");
  });

  it("on failure shows the error and keeps the modal open", async () => {
    makeApiCall.mockResolvedValue({ status: false, message: "Name already in use" });
    const { onHide, onSaved } = renderModal();
    fillRequired();
    await submit();
    expect(notify).toHaveBeenCalledWith("error", "Error", "Name already in use");
    expect(onHide).not.toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /submit/i })).toBeInTheDocument();
  });
});
