import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { UnknownPath } from "../../router";

const PATHS = ["/dashboard", "/automation/autopilot", "/automation/rule-book", "/history", "/rule-book-old/history", "/setting"];

function Where() {
  const { pathname, search } = useLocation();
  return <div data-testid="at">{pathname + search}</div>;
}

function renderAt(url: string) {
  return render(
    <MemoryRouter initialEntries={[url]}>
      <Routes>
        {PATHS.map((p) => <Route key={p} path={p} element={<Where />} />)}
        <Route path="*" element={<UnknownPath paths={PATHS} userType="3" />} />
      </Routes>
    </MemoryRouter>,
  );
}

describe("UnknownPath", () => {
  afterEach(cleanup);
  it("sends a short path to the one real route ending with it, keeping the query", () => {
    renderAt("/autopilot?setup=1");
    expect(screen.getByTestId("at").textContent).toBe("/automation/autopilot?setup=1");
  });

  it("sends the old /settings address to /setting, keeping the query", () => {
    renderAt("/settings?tab=accounts");
    expect(screen.getByTestId("at").textContent).toBe("/setting?tab=accounts");
  });

  it("says the page is not available when nothing matches", () => {
    renderAt("/no-such-page");
    expect(screen.getByText("This page is not available")).toBeTruthy();
  });

  it("does not guess when two routes end the same way", () => {
    renderAt("/x/history-not-here/history");
    expect(screen.getByText("This page is not available")).toBeTruthy();
  });

  it("leaves / to the shell", () => {
    const { container } = renderAt("/");
    expect(container.textContent).toBe("");
  });
});
