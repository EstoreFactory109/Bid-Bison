import React from "react";

/**
 * The shared frame of the public auth pages (Sign in, Sign up, Accept invite): background,
 * glass card and logo. Styles come from the global `auth-*` classes in GlobalStyle.
 */
function AuthShell({ cardClassName = "", children }: { cardClassName?: string; children: React.ReactNode }) {
  return (
    <div
      className="d-flex flex-column flex-column-fluid flex-lg-row bgi-size-cover bgi-attachment-fixed bgi-position-center bgi-no-repeat auth-shell"
      style={{
        minHeight: "100vh",
        overflowY: "hidden",
        backgroundImage: `url(/assets/media/bg.jpg)`,
      }}
    >
      <div className="d-flex flex-column-fluid flex-lg-row-auto justify-content-center justify-content-lg-end p-12 p-lg-40 mx-auto position-relative">
        <div className="b1" />
        <div className="b2" />

        <div
          className={`d-flex flex-column align-items-stretch flex-center rounded-4 w-md-600px p-20 auth-card ${cardClassName}`.trim()}
        >
          <div className=" text-center">
            <img src="/assets/media/bidbison_logo.png" style={{ height: "120px" }} alt="" />
          </div>
          {children}
        </div>
      </div>
    </div>
  );
}

export default AuthShell;
