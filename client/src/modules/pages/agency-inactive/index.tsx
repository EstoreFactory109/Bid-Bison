import React from "react";
import { useNavigate } from "react-router-dom";
import { signOutEverywhere } from "../../../core/auth/esfSession";

/**
 * Full-screen lockout shown when an agency (or a client of an inactive agency)
 * is suspended. Unlike the subscription "Premium Access Required" modal, there
 * is NO self-serve upgrade path — agency billing is handled externally, so the
 * only action is to contact support (and sign out).
 */
const AgencyInactive = () => {
  const navigate = useNavigate();
  const supportEmail = "support@bidbison.com";

  return (
    <div
      style={{
        position: "fixed",
        inset: 0,
        zIndex: 2000,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        background:
          "linear-gradient(135deg, var(--color-primary, #4b3fb5) 0%, var(--color-primary-active, #2f2680) 100%)",
      }}
    >
      <div
        style={{
          maxWidth: 520,
          width: "100%",
          background: "rgba(255,255,255,0.98)",
          borderRadius: 20,
          boxShadow: "0 25px 50px rgba(0,0,0,0.28)",
          padding: "40px 32px",
          textAlign: "center",
        }}
      >
        <div
          className="d-inline-flex align-items-center justify-content-center rounded-circle mb-4"
          style={{
            width: 80,
            height: 80,
            background: "rgba(229,72,77,0.12)",
          }}
        >
          <i className="fas fa-lock" style={{ fontSize: "2rem", color: "#E5484D" }} />
        </div>

        <h3 className="fw-bold mb-3" style={{ fontSize: "1.6rem", color: "#1f1f1f" }}>
          Account Inactive
        </h3>

        <p className="mb-2 fs-5" style={{ color: "#444" }}>
          Please contact support to activate your agency account.
        </p>
        <p className="mb-5" style={{ color: "#777", fontSize: "0.95rem" }}>
          Your agency portal, and all of its client accounts, are temporarily
          locked. Once your account is reactivated, sign in again to restore full
          access.
        </p>

        <div className="d-flex flex-column flex-sm-row gap-3 justify-content-center">
          <a
            href={`mailto:${supportEmail}`}
            className="btn btn-primary fw-bold px-5 py-3"
            style={{ borderRadius: 50 }}
          >
            <i className="fas fa-headset me-2" />
            Contact Support
          </a>
          <button
            type="button"
            className="btn btn-light fw-bold px-5 py-3"
            style={{ borderRadius: 50 }}
            onClick={async () => {
              // Common login: signs out of eStore Factory (every app) and goes to its sign-in page.
              if (await signOutEverywhere()) return;
              navigate("/sign-in", { replace: true });
            }}
          >
            Sign Out
          </button>
        </div>
      </div>
    </div>
  );
};

export default AgencyInactive;
