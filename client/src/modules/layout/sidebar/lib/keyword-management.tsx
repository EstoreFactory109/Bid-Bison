import { GetLinks } from "../../../../core";
import BetaBadge from "../../../../component/beta-badge";

export default [
  {
    key: "/ketword-management",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-book fs-1"></i>
      </span>
    ),
    label: "Keyword Management",
    children: [
      {
        // Matches the label. The tab paths below it map back to this key for
        // highlighting — see selectedMenu() in sidebar/index.tsx.
        key: "/keyword-management/keyword-harvesting",
        icon: (
          <span className="menu-bullet">
            <span className="bullet bullet-dot" />
          </span>
        ),
        label: GetLinks(
          "/keyword-management/keyword-harvesting",
          <>Keyword Harvesting<BetaBadge /></>
        ),
      },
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
