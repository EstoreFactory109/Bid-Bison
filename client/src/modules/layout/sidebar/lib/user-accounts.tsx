import { GetLinks } from "../../../../core";

export default [
  {
    key: "/user-accounts",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline  ki-profile-user fs-1"></i>
      </span>
    ),
    label: GetLinks("/user-accounts", "Manage Clients"),
  },
];
