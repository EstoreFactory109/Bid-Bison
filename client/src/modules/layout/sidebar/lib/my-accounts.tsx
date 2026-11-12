import { GetLinks } from "../../../../core";

/** Account manager portal: the accounts the admin assigned to them. */
export default [
  {
    key: "/my-accounts",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-people fs-1"></i>
      </span>
    ),
    label: GetLinks("/my-accounts", "My Accounts"),
  },
];
