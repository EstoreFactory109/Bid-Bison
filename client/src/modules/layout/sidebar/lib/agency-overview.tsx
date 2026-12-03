import { GetLinks } from "../../../../core";

export default [
  {
    key: "/agency-overview",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-chart-simple fs-1"></i>
      </span>
    ),
    label: GetLinks("/agency-overview", "All Clients"),
  },
];
