import React from "react";

/**
 * "BETA" marker for a tab or heading.
 *
 * Filled amber with dark text, never coloured text on a transparent ground. The tabs this
 * sits on invert as they activate — white-on-primary when selected, muted-on-transparent
 * when not, and both again in dark theme — so a coloured word would be legible in some of
 * those states and washed out in others. A filled pill reads identically in all of them,
 * which is the whole point of the marker: a warning that disappears in the state the user
 * happens to be in is not a warning.
 *
 * The colours are literals rather than theme tokens deliberately. "Caution" has to mean the
 * same thing in light and dark, and this pair clears contrast requirements against both.
 */
const BetaBadge = ({ className = "" }: { className?: string }) => (
  <span
    className={`ms-2 align-middle ${className}`.trim()}
    style={{
      background: "#F5A524",
      color: "#3F2E00",
      fontSize: "9px",
      fontWeight: 700,
      letterSpacing: "0.5px",
      lineHeight: 1,
      padding: "3px 6px",
      borderRadius: "4px",
      verticalAlign: "middle",
      whiteSpace: "nowrap",
    }}
  >
    BETA
  </span>
);

export default BetaBadge;
