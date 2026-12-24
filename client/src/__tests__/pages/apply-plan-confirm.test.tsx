import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { ApplyPlanConfirm } from "../../modules/pages/autopilot/lib/apply-plan-confirm";

afterEach(cleanup);

const open = () => fireEvent.click(screen.getByText("Apply"));
const confirm = async () => {
  const ok = await screen.findAllByText("Apply");
  fireEvent.click(ok[ok.length - 1]!.closest("button")!);
};

describe("ApplyPlanConfirm", () => {
  it("applies only this plan when the box is left unticked", async () => {
    const onApply = vi.fn();
    render(<ApplyPlanConfirm onApply={onApply}><button>Apply</button></ApplyPlanConfirm>);
    open();
    expect(await screen.findByText("Apply the next plans by themselves too")).toBeTruthy();
    await confirm();
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(false));
  });

  it("ticked: says Autopilot stops asking, and passes the choice on", async () => {
    const onApply = vi.fn();
    render(<ApplyPlanConfirm onApply={onApply}><button>Apply</button></ApplyPlanConfirm>);
    open();
    fireEvent.click(await screen.findByText("Apply the next plans by themselves too"));
    expect(await screen.findByText(/stops asking/)).toBeTruthy();
    await confirm();
    await waitFor(() => expect(onApply).toHaveBeenCalledWith(true));
  });
});
