import { GetLinks } from "../../../../core";

export default [
  {
    key: "/user-activity",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-time fs-1"></i>
      </span>
    ),
    label: GetLinks("/user-activity", "User Activity"),
  },
];
