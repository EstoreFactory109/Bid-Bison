import { GetLinks } from "../../../../core";

/** Admin: invite account managers and choose which accounts each one sees. */
export default [
  {
    key: "/account-managers",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-briefcase fs-1"></i>
      </span>
    ),
    label: GetLinks("/account-managers", "Account Managers"),
  },
];
