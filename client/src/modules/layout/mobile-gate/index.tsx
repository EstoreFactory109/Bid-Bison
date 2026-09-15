import React, { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { DesktopOutlined } from "@ant-design/icons";

/**
 * Blocks the app below laptop width and asks the visitor to switch.
 *
 * Bid-Bison is a data console — campaign tables, the rule builder and the
 * day-parting grid all assume a wide viewport, and a phone renders them as
 * something unusable rather than something small. Saying so plainly is kinder
 * than letting someone fight a layout that was never meant for the screen.
 *
 * Width, not user agent. A user agent tells you what the device calls itself,
 * which is neither reliable nor the thing that actually matters; the width is.
 * It also means a narrowed desktop window gets the same answer, and gets it back
 * the moment the window is widened — no reload.
 */

/** Below this the layout stops working, so this is where the notice starts. */
const DESKTOP_MIN_WIDTH = 1024;
const NARROW_QUERY = `(max-width: ${DESKTOP_MIN_WIDTH - 1}px)`;

/**
 * Paths that must render on a phone no matter what.
 *
 * Amazon's OAuth flow ends by redirecting the browser back here with a
 * single-use `code`, and these pages exchange it on mount. Somebody who starts
 * the connect flow on their phone lands here on their phone — showing the notice
 * instead would skip that exchange and burn the code, so the connection would
 * fail and could not simply be retried on a laptop. The rest of the app is
 * blocked; this one step is not.
 */
const OAUTH_CALLBACK_PATHS = ["/callback-ads", "/callbackads", "/callbacksp"];

/** Reads the query once, tolerating environments without matchMedia. */
function readIsNarrow(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    // Nothing to measure — never block a visitor we cannot size up.
    return false;
  }
  return window.matchMedia(NARROW_QUERY).matches;
}

const MobileGate = ({ children }: { children: React.ReactNode }) => {
  const [isNarrow, setIsNarrow] = useState(readIsNarrow);
  const { pathname } = useLocation();

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return;
    }
    const mql = window.matchMedia(NARROW_QUERY);
    const onChange = (e: MediaQueryListEvent) => setIsNarrow(e.matches);

    // Re-read on mount: the window can be resized between the initial state and
    // this effect, and on rotation some browsers fire nothing at all.
    setIsNarrow(mql.matches);

    mql.addEventListener("change", onChange);
    return () => mql.removeEventListener("change", onChange);
  }, []);

  const isOauthCallback = OAUTH_CALLBACK_PATHS.some(
    (p) => pathname.toLowerCase() === p || pathname.toLowerCase().startsWith(`${p}/`)
  );

  if (!isNarrow || isOauthCallback) return <>{children}</>;

  return (
    <div
      style={{
        minHeight: "100dvh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "32px 24px",
        background: "#f5f7fa",
        textAlign: "center",
      }}
    >
      <div style={{ maxWidth: 420 }}>
        <DesktopOutlined style={{ fontSize: 48, color: "#1677ff" }} />
        <h1
          style={{
            margin: "20px 0 10px",
            fontSize: 22,
            fontWeight: 600,
            color: "#1f2937",
          }}
        >
          Please switch to a desktop or laptop
        </h1>
        <p style={{ margin: 0, fontSize: 15, lineHeight: 1.6, color: "#4b5563" }}>
          Bid Bison is built for a larger screen — the campaign tables, rule
          builder and reports need the room. Open it on a desktop or laptop to
          continue.
        </p>
      </div>
    </div>
  );
};

export default MobileGate;
