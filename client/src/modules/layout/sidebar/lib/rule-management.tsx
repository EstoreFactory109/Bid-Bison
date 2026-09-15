// import Icons from "../../../../components/icons";
import { GetLinks } from "../../../../core";

export default [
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
