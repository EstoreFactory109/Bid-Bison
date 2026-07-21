import React from "react";
import { Link } from "react-router-dom";

const RED = "#E5484D";

export default [
  {
    key: "/book-a-call",
    className: "book-a-call-menu-item",
    icon: (
      <span className="menu-icon">
        <i className="ki-outline ki-calendar fs-1" />
      </span>
    ),
    label: (
      <Link to="/book-a-call">
        Book a Call
      </Link>
    ),
    style: {
      border: `1px solid ${RED}`,
      borderRadius: "6px",
      marginTop: "8px",
    },
  },
];
