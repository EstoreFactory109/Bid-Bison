import React, { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { MakeApiCall } from "../../../apis/make-api-call";

function AccountSetup() {
  const navigate = useNavigate();
  const [status, setStatus] = useState(0); // 0=pending, 1=completed, 2=failed

  useEffect(() => {
    const userData = JSON.parse(localStorage.getItem("user_data") || "{}");
    const userId = userData?.id;

    if (!userId) {
      navigate("/sign-in");
      return;
    }

    const interval = setInterval(async () => {
      const response = await MakeApiCall("check-migration-status", "post", {
        user_id: userId,
      });
      if (response?.status && response?.data) {
        const migrationStatus = Number(response.data.migration_status);
        setStatus(migrationStatus);
        if (migrationStatus === 1) {
          clearInterval(interval);
          // Update localStorage so PageIndex doesn't redirect back here
          const storedData = JSON.parse(localStorage.getItem("user_data") || "{}");
          storedData.migration_status = 1;
          localStorage.setItem("user_data", JSON.stringify(storedData));
          setTimeout(() => {
            navigate("/dashboard", { replace: true });
          }, 1500);
        } else if (migrationStatus === 2) {
          clearInterval(interval);
        }
      }
    }, 5000);

    return () => clearInterval(interval);
  }, []);

  return (
    <div
      className="d-flex flex-column flex-column-fluid flex-lg-row bgi-size-cover bgi-attachment-fixed bgi-position-center bgi-no-repeat"
      style={{
        height: "100%",
        backgroundImage: `url(/assets/media/bg.jpg)`,
      }}
    >
      <div className="d-flex flex-column-fluid flex-lg-row-auto justify-content-center justify-content-lg-end p-12 p-lg-40 mx-auto position-relative">
        <div
          className="d-flex flex-column align-items-stretch flex-center rounded-4 w-md-600px p-20"
          style={{
            backgroundColor: "rgb(0 0 0 / 64%)",
            backdropFilter: "blur(11px)",
            border: "3px solid rgb(37 37 37)",
          }}
        >
          <div className="text-center">
            <img
              src="/assets/media/bidbison_logo.png"
              style={{ height: "150px" }}
              alt="Bid Bison"
            />
          </div>
          <div className="d-flex flex-center flex-column flex-column-fluid px-lg-10 pb-15 pb-lg-10">
            {status === 2 ? (
              <div className="text-center">
                <div className="mb-8">
                  <i
                    className="fas fa-exclamation-triangle"
                    style={{ fontSize: "3rem", color: "#ff4d4f" }}
                  />
                </div>
                <h2 className="text-gray-900 fw-bold fs-2 mb-5">
                  Account Setup Failed
                </h2>
                <p className="text-gray-500 fw-semibold fs-5 mb-8">
                  Something went wrong while setting up your account. Please
                  contact support for assistance.
                </p>
                <button
                  className="btn btn-light h-50px px-10"
                  onClick={() => {
                    localStorage.clear();
                    navigate("/sign-in");
                  }}
                >
                  Back to Sign In
                </button>
              </div>
            ) : status === 1 ? (
              <div className="text-center">
                <div className="mb-8">
                  <i
                    className="fas fa-check-circle"
                    style={{ fontSize: "3rem", color: "#52c41a" }}
                  />
                </div>
                <h2 className="text-gray-900 fw-bold fs-2 mb-5">
                  Account Ready!
                </h2>
                <p className="text-gray-500 fw-semibold fs-5">
                  Redirecting you to login...
                </p>
              </div>
            ) : (
              <div className="text-center">
                <div className="mb-8">
                  <span
                    className="spinner-border"
                    style={{ width: "3rem", height: "3rem", color: "#3699FF" }}
                  />
                </div>
                <h2 className="text-gray-900 fw-bold fs-2 mb-5">
                  Setting Up Your Account
                </h2>
                <p className="text-gray-500 fw-semibold fs-5 mb-3">
                  We're preparing your database and configuring your workspace.
                </p>
                <p className="text-gray-600 fw-semibold fs-6">
                  This may take a few minutes. Please don't close this page.
                </p>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

export default AccountSetup;
