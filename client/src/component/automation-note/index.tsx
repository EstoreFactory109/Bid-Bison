import { useNavigate } from "react-router-dom";

/**
 * "You can have this done for you."
 *
 * Bid strategies, keyword harvesting and stock rules each have their own page, and each page
 * was built as though it were the whole feature. It is not: all three can be run by the same
 * automation, switched on and off in one place, and reported on in one history. A seller who
 * reached one of these pages from the menu had no way to learn that — they could build
 * strategies by hand for months without ever finding out the product would do it for them.
 *
 * Phrased as an offer, not as orientation. On a page where someone is already doing the work
 * themselves, "this is part of a bigger thing" is a fact about our architecture; "we can do
 * this for you" is a fact about their afternoon.
 *
 * The button opens the matching dialog on the Autopilot page — the bid targets from the
 * strategies page, the harvesting thresholds from the harvesting page, and so on. Landing on
 * the page and leaving them to find the right card would be the same "relocating the problem"
 * the dialogs were introduced to avoid.
 *
 * Amber, the same #F5A524 the BETA marker uses, and for the same reason: this is the colour
 * this product has already taught people means "the automatic part". A second accent for the
 * same idea would make them two ideas. The colours are literals rather than theme tokens,
 * matching BetaBadge — a filled ground with dark text reads identically in light and dark
 * theme, where tinted text on a transparent ground washes out in one of them.
 *
 * NOT shown on the Autopilot page itself, for the obvious reason.
 */
/**
 * Which setup dialog the Autopilot page should open on arrival. The page reads this back off
 * the query string, so the seller lands on the thing they were already looking at rather
 * than on a page of three cards they then have to match against where they came from.
 */
export type AutomationTarget = "bid" | "harvesting" | "stock";

const AutomationNote = ({
  /** What this page's work is, finishing "…your <what>". Keep it to two or three words. */
  what = "rules",
  target,
  className = "",
}: {
  what?: string;
  target: AutomationTarget;
  className?: string;
}) => {
  const navigate = useNavigate();

  return (
    <div
      className={`d-flex align-items-center gap-3 flex-wrap ${className}`}
      style={{
        background: "rgba(245, 165, 36, 0.12)",
        borderLeft: "3px solid #F5A524",
        borderRadius: 6,
        padding: "14px 18px",
      }}
    >
      <i className="ki-outline ki-rocket fs-2x" style={{ color: "#B07400" }} />
      <div className="fs-6 flex-grow-1" style={{ minWidth: 220 }}>
        <span className="fw-bold">You don't have to build these by hand.</span>{" "}
        Bid Bison's AI can set up and manage your {what} for you, and keep them current as your
        campaigns move.
      </div>
      {/* A button, not an <a>: this is a single-page app, and an href would reload the whole
          bundle to reach a route the router already has.

          Styled explicitly rather than with .btn-primary, which the theme paints in its own
          blue — against an amber ground that reads as two unrelated things stuck together. */}
      <button
        type="button"
        onClick={() => navigate(`/automation/autopilot?setup=${target}`)}
        className="flex-shrink-0"
        style={{
          background: "#F5A524",
          color: "#3F2E00",
          border: "none",
          borderRadius: 6,
          padding: "8px 18px",
          fontWeight: 700,
          cursor: "pointer",
          whiteSpace: "nowrap",
        }}
      >
        Let AI do it
      </button>
    </div>
  );
};

export default AutomationNote;
