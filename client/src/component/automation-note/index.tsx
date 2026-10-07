import { useNavigate } from "react-router-dom";

/**
 * "This is one part of something bigger, and here is the rest of it."
 *
 * Bid strategies, keyword harvesting and stock rules each have their own page, and each page
 * was built as if it were the whole feature. It is not: all three are run by the same
 * automation, switched on and off in one place, and reported on in one history. A seller who
 * reached one of these pages from the menu had no way to learn that — they could change a
 * harvesting threshold for months without ever finding out what else was running on their
 * account, or that there was a single switch for all of it.
 *
 * Deliberately a quiet line rather than a banner. It is orientation, not a warning, and it is
 * not about the page it sits on; competing with that page's own content would be worse than
 * not being read.
 *
 * NOT shown on the Autopilot page itself, for the obvious reason.
 */
const AutomationNote = ({ className = "" }: { className?: string }) => {
  const navigate = useNavigate();

  return (
    <div className={`d-flex align-items-start gap-2 text-muted fs-8 ${className}`}>
      <i className="ki-outline ki-information-5 fs-5 mt-1 flex-shrink-0" />
      <div>
        This is one part of Bid Bison's AI automation — bid strategies, keyword harvesting
        and stock rules all run together. To switch it on or off, or see everything it has
        changed on your account,{" "}
        {/* A button, not an <a>: this is a single-page app, and an href would reload the
            whole bundle to reach a route the router already has. */}
        <button
          type="button"
          className="btn btn-link p-0 align-baseline fs-8 fw-semibold"
          onClick={() => navigate("/automation/autopilot")}
        >
          visit Autopilot
        </button>
        .
      </div>
    </div>
  );
};

export default AutomationNote;
