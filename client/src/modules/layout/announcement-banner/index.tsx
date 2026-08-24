import React, { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { CloseOutlined } from "@ant-design/icons";

// Bump the suffix if the message ever changes and dismissed users should see it again.
// Bumped to v2 when the billing date moved from October 1 to September 1 — users who had
// already dismissed the October version need to see the corrected date.
const DISMISS_KEY = "announcement_subscription_start_v2";
const CSS_VAR = "--announcement-banner-height";

const AnnouncementBanner = () => {
  const [dismissed, setDismissed] = useState(
    () => localStorage.getItem(DISMISS_KEY) === "1"
  );
  const barRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = barRef.current;
    if (dismissed || !el) {
      document.documentElement.style.setProperty(CSS_VAR, "0px");
      return;
    }

    const setHeight = () =>
      document.documentElement.style.setProperty(CSS_VAR, `${el.offsetHeight}px`);
    setHeight();

    const observer = new ResizeObserver(setHeight);
    observer.observe(el);
    return () => {
      observer.disconnect();
      document.documentElement.style.setProperty(CSS_VAR, "0px");
    };
  }, [dismissed]);

  if (dismissed) return null;

  return (
    <div
      ref={barRef}
      role="banner"
      style={{
        position: "relative",
        zIndex: 1200,
        width: "100%",
        background:
          "linear-gradient(90deg, var(--color-primary) 0%, var(--color-primary-active) 100%)",
        color: "#fff",
        padding: "8px 40px 8px 16px",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        flexWrap: "wrap",
        gap: "6px",
        fontSize: "13px",
        lineHeight: 1.4,
        textAlign: "center",
      }}
    >
      <span>
        <strong>Heads up:</strong> subscription billing begins{" "}
        <strong>September 1, 2026</strong>. On a free trial? Add a payment
        method within 3 months of starting to keep your access.
      </span>
      <Link
        to="/pricing"
        style={{
          color: "#fff",
          fontWeight: 600,
          textDecoration: "underline",
          whiteSpace: "nowrap",
        }}
      >
        View Plans
      </Link>
      <button
        onClick={() => {
          localStorage.setItem(DISMISS_KEY, "1");
          setDismissed(true);
        }}
        aria-label="Dismiss announcement"
        style={{
          position: "absolute",
          right: "10px",
          top: "50%",
          transform: "translateY(-50%)",
          background: "transparent",
          border: "none",
          color: "#fff",
          cursor: "pointer",
          display: "flex",
          alignItems: "center",
          padding: "4px",
        }}
      >
        <CloseOutlined style={{ fontSize: "12px" }} />
      </button>
    </div>
  );
};

export default AnnouncementBanner;
