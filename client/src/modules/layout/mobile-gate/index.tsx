import React, { useEffect, useState } from "react";
import { useLocation } from "react-router-dom";
import { DesktopOutlined } from "@ant-design/icons";
import { useTheme } from "../../../app/theme/ThemeContext";
import { brand, getThemeTokens } from "../../../app/theme/tokens";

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
 *
 * Colours come from the app's own tokens rather than fixed hex values, so this
 * screen follows the light/dark switch like everything else. It is the first
 * thing some visitors ever see of the product, and a stray white page in a dark
 * app reads as a crash.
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
  const { mode } = useTheme();
  const t = getThemeTokens(mode);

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
        padding: "40px 24px",
        background: t.appBg,
        textAlign: "center",
      }}
    >
      <div style={{ maxWidth: 560, width: "100%" }}>
        {/* A tinted disc rather than a bare glyph — the same treatment the app
            gives its own empty states, and it keeps the icon legible on both
            backgrounds. */}
        <div
          style={{
            width: 96,
            height: 96,
            margin: "0 auto 28px",
            borderRadius: "50%",
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            background: t.primarySoft,
            border: `1px solid ${t.border}`,
          }}
        >
          <DesktopOutlined style={{ fontSize: 44, color: brand.primary }} />
        </div>

        <h1
          style={{
            margin: "0 0 16px",
            fontSize: 32,
            lineHeight: 1.25,
            fontWeight: 600,
            color: t.textPrimary,
          }}
        >
          Please switch to a desktop or laptop
        </h1>

        <p
          style={{
            margin: 0,
            fontSize: 18,
            lineHeight: 1.65,
            color: t.textSecondary,
          }}
        >
          Bid Bison is built for a larger screen — the campaign tables, rule
          builder and reports need the room. Open it on a desktop or laptop to
          continue.
        </p>
      </div>
    </div>
  );
};

export default MobileGate;
