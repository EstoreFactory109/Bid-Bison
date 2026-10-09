import React from "react";
import { Link } from "react-router-dom";

const Footer = () => {
  return (
    <div id="kt_app_footer" className="app-footer pb-3">
      <div className="app-container container-fluid d-flex flex-column flex-md-row flex-center flex-md-stack">
        {/*begin::Copyright*/}
        <div className="text-gray-700 order-2 order-md-1">
          <span className="fw-semibold me-0">Copyright ©</span>
          <span className="text-primary fw-bolder text-hover-primary mx-1">
            Bid Bison
          </span>
          <span className="fw-semibold me-1"> {new Date().getFullYear()}. All rights reserved.</span>
        </div>
        {/*end::Copyright*/}
        {/*begin::Menu*/}
        <ul className="menu menu-gray-600 menu-hover-primary fw-semibold order-1">
          <li className="menu-item">
            <a href="https://www.bidbison.com/" className="menu-link px-2">
              About
            </a>
          </li>
          <li className="menu-item">
            <Link to="/support" className="menu-link px-2">
              Support
            </Link>
          </li>
        </ul>
        {/*end::Menu*/}
      </div>
    </div>
  );
};

export default Footer;
