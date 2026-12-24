// import Icons from "../../../../components/icons";
import { GetLinks } from "../../../../core";
import BetaBadge from "../../../../component/beta-badge";
import { ApprovalDot } from "../../../../component/ai-activity/approval-notice";

/**
 * Whether this session may see Autopilot. Written by the backend onto user_data during the
 * token refresh, because only the server knows the pilot allowlist.
 *
 * Defaults to FALSE on anything unexpected — missing key, unparseable JSON, storage
 * unavailable. Hiding a feature someone is entitled to is a visible, reportable annoyance;
 * showing one they cannot use is a dead link they are left to puzzle over.
 */
function autopilotEnabled(): boolean {
  try {
    const raw = localStorage.getItem("user_data");
    if (!raw) return false;
    return JSON.parse(raw)?.autopilot_enabled === true;
  } catch {
    return false;
  }
}

/**
 * A FUNCTION, not an array.
 *
 * This module used to export the menu as a module-level array, which meant
 * autopilotEnabled() ran once when the bundle loaded — before PageIndex's token refresh
 * had written the flag into user_data. The answer was therefore always false and baked in
 * for the life of the page, so Autopilot was hidden from every account including the pilot
 * ones. getSidebarPayload() is already called on every render, so exporting a function is
 * all that was needed for the flag to be read when it is actually known.
 */
const ruleManagementMenu = () => [
  {
    key: "/automation",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-notification-circle fs-1"></i>
      </span>
    ),
    label: "Automation",
    children: [
      {
        // Points at the first tab, which is what the page actually opens on. The other
        // two tab paths map back to this key for highlighting — see selectedMenu() in
        // sidebar/index.tsx.
        key: "/automation/ai-strategies",
        icon: (
          <span className="menu-bullet">
            <span className="bullet bullet-dot" />
          </span>
        ),
        label: GetLinks("/automation/ai-strategies", "AI Strategies & Rules"),
      },
      // Autopilot is shown only to accounts that can actually use it.
      //
      // The flag is resolved server-side (the pilot allowlist lives in the environment) and
      // arrives on user_data via the token refresh PageIndex performs on mount. Shown
      // unconditionally, every tenant would get a menu entry leading to a page that tells
      // them it is unavailable — a dead link for all but the pilot accounts. Absent or
      // false hides it, so the safe state is also the default before the refresh lands.
      ...(autopilotEnabled() ? [{
        // Added here rather than as its own top-level menu file: sidebar/lib/ai-strategies.tsx
        // exists but is never imported by lib/index.tsx, so that route produces a page nobody
        // can reach. This parent IS spread into both the `users` and `agency` menus.
        key: "/automation/autopilot",
        icon: (
          <span className="menu-bullet">
            <span className="bullet bullet-dot" />
          </span>
        ),
        // Same marker the Stock Rules and Manage Negatives tabs carry. Autopilot changes
        // live bids on its own, so it is the entry that most needs saying so.
        // The dot: an Ask me first plan or budget step waiting for the seller's OK.
        label: GetLinks("/automation/autopilot", <>Autopilot<BetaBadge /><ApprovalDot /></>),
      }] : []),
      {
        key: "/automation/day-parting",
        icon: (
          <span className="menu-bullet">
            <span className="bullet bullet-dot" />
          </span>
        ),
        label: GetLinks("/automation/day-parting", "Day Parting"),
      },
      // Manual Keyword Harvesting lives under the "Keyword Management" section
      // (see keyword-management.tsx) — Automation is only for rule-based automation.
      // {
      //   key: "/keyword-management/keyword",
      //   icon: (
      //     <span className="menu-bullet">
      //       <span className="bullet bullet-dot" />
      //     </span>
      //   ),
      //   label: GetLinks("/keyword-management/keyword", "Keywords"),
      // },
    ],
  },
];

// export default [
//   {
//     key: "/automation",
//     icon: (
//       <span className="menu-icon">
//         <i className="ki-outline ki-cheque fs-1"></i>
//       </span>
//     ),
//     label: GetLinks("/automation", "Rule Management"),
//   },
// ];

export default ruleManagementMenu;
