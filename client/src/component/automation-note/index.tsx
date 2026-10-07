import { useNavigate } from "react-router-dom";

/**
 * "This is one part of something bigger, and here is the rest of it."
 *
 * Bid strategies, keyword harvesting and stock rules each have their own page, and each page
 * was built as though it were the whole feature. It is not: all three are run by the same
 * automation, switched on and off in one place, and reported on in one history. A seller who
 * reached one of these pages from the menu had no way to learn that — they could adjust a
 * harvesting threshold for months without ever finding out what else ran on their account,
 * or that there was a single switch for all of it.
 *
 * Amber, the same #F5A524 the BETA marker uses, and for the same reason: this is the colour
 * this product has already taught people means "the automatic part". A second accent for the
 * same idea would make them two ideas.
 *
 * The colours are literals rather than theme tokens, matching BetaBadge. A filled ground with
 * dark text reads identically in light and dark theme, where tinted text on a transparent
 * ground washes out in one of them.
 *
 * NOT shown on the Autopilot page itself, for the obvious reason.
 */
const AutomationNote = ({ className = "" }: { className?: string }) => {
  const navigate = useNavigate();

  return (
    <div
      className={`d-flex align-items-start gap-3 ${className}`}
      style={{
        background: "rgba(245, 165, 36, 0.12)",
        borderLeft: "3px solid #F5A524",
        borderRadius: 6,
        padding: "14px 16px",
      }}
    >
      <i className="ki-outline ki-rocket fs-2" style={{ color: "#B07400", marginTop: 1 }} />
      <div className="fs-7">
        This is one part of <span className="fw-bold">Bid Bison's AI automation</span> — bid
        strategies, keyword harvesting and stock rules all run together. To switch it on or
        off, or see everything it has changed on your account,{" "}
        {/* A button, not an <a>: this is a single-page app, and an href would reload the
            whole bundle to reach a route the router already has.

            Styled explicitly rather than with .btn-link, which the theme renders in its own
            link colour on its own baseline — against an amber ground that came out as an
            all-but-invisible word in the middle of a sentence. */}
        <button
          type="button"
          onClick={() => navigate("/automation/autopilot")}
          style={{
            background: "none",
            border: "none",
            padding: 0,
            font: "inherit",
            fontWeight: 700,
            color: "#8A5A00",
            textDecoration: "underline",
            cursor: "pointer",
          }}
        >
          visit Autopilot
        </button>
        .
      </div>
    </div>
  );
};

export default AutomationNote;
