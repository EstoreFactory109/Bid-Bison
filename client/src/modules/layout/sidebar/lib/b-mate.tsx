import { GetLinks } from "../../../../core";
import BetaBadge from "../../../../component/beta-badge";

export default [
  {
    key: "/b-mate",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-message-programming fs-1"></i>
      </span>
    ),
    label: GetLinks("/b-mate", <>B Mate<BetaBadge /></>),
  },
];
