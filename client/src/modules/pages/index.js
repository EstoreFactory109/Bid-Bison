import React, { useState, useEffect, useLayoutEffect } from "react";
import { Modal } from "antd";
import PageRouter from "../../router";
import Sidebar from "../layout/sidebar";
import Header from "../layout/header";
import Footer from "../layout/footer";
import { PageJsWrapper } from "./style";
import { Outlet, useLocation, useNavigate } from "react-router-dom";
const PageIndex = () => {
  const [isTokenChecking, setIsTokenChecking] = useState(true);
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarToggle, setSidebarToggle] = useState(false);
  const [showPlanAlert, setShowPlanAlert] = useState(false);
  useEffect(() => {
    if (localStorage.getItem("token")) {
      // Check if account setup is still pending
      const userDataRaw = localStorage.getItem("user_data");
      const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
      const migrationStatus = Number(userData?.migration_status);
      if (migrationStatus === 0 || migrationStatus === 2) {
        navigate("/account-setup", { replace: true });
        return;
      }

      console.log(location?.pathname, "-----location?.pathname");
      setTimeout(() => {
        setIsTokenChecking(false);

        const path =
          location?.pathname == "/"
            ? localStorage.getItem("user_type") == 1
              ? `/manage-user`
              : "/dashboard"
            : `${location?.pathname}${location?.search}`;
        navigate(`${path}`, { replace: true });
      }, 3500);
    } else {
      navigate("/sign-in");
    }
  }, []); // Empty dependency array ensures this effect runs only once

  // Check subscription status on route changes
  useEffect(() => {
    if (!isTokenChecking) {
      // Don't show alert on subscription-plan page

      const userDataRaw = localStorage.getItem("user_data");
      const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
      const stripeStatus = userData?.stripe_status;
      const isAllowed =
        stripeStatus === "trialing" ||
        stripeStatus === "active" ||
        stripeStatus === "canceling";
      if (isAllowed) {
        setShowPlanAlert(!isAllowed);
      } else if (
        location?.pathname === "/subscription-plan" ||
        location?.pathname === "/subscription/checkout-success" ||
        location?.pathname === "/setting"
      ) {
        setShowPlanAlert(false);
      } else if (
        location?.pathname !== "/manage-user" &&
        location?.pathname !== "/subscription-plan"
      ) {
        setShowPlanAlert(true);
      }
      // if (location.pathname === "/subscription-plan") {
      //   setShowPlanAlert(false);
      //   return;
      // }

      // try {
      //   const userDataRaw = localStorage.getItem("user_data");
      //   const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
      //   const stripeStatus = userData?.stripe_status;
      //   const isAllowed =
      //     stripeStatus === "trialing" || stripeStatus === "active";
      //   setShowPlanAlert(!isAllowed);
      // } catch (e) {
      //   setShowPlanAlert(true);
      // }
    }
  }, [location.pathname, isTokenChecking]);

  useLayoutEffect(() => {
    function updateSize() {
      if (window.innerWidth < 992) {
        setSidebarToggle(true);
      } else {
        setSidebarToggle(false);
      }
    }
    window.addEventListener("resize", updateSize);
    updateSize();

    return () => window.removeEventListener("resize", updateSize);
  }, []);

  useEffect(() => {
    if (sidebarToggle) {
      document.body.style.overflow = "hidden";
    } else {
      document.body.style.overflow = "";
    }
  }, [sidebarToggle]);

  return (
    <>
      {isTokenChecking ? (
        <PageJsWrapper
          style={{
            height: "100%",
          }}
        >
          <div
            style={{
              height: "100%",
              // margin: "auto",
              // position: "absolute",
              // inset: 0,
              // width: "fit-content",
              // height: "fit-content",
              // display: "grid",
              // justifyItems: "center",
            }}
          >
            <svg>
              <text
                x="50%"
                y="50%"
                dy=".35em"
                text-anchor="middle"
                style={{
                  fontSize: window.innerWidth >= 992 ? "100px" : "70px",
                  fontWeight: "800",
                }}
              >
                Bid Bison
              </text>
            </svg>
          </div>
        </PageJsWrapper>
      ) : (
        <div className="page d-flex flex-row flex-column-fluid">
          <Sidebar
            sidebarToggle={sidebarToggle}
            setSidebarToggle={setSidebarToggle}
          />
          <div
            className="wrapper d-flex flex-column flex-row-fluid"
            id="kt_wrapper"
          >
            <Header
              sidebarToggle={sidebarToggle}
              setSidebarToggle={setSidebarToggle}
            />
            <div
              className="content d-flex flex-column flex-column-fluid"
              id="kt_content"
            >
              {showPlanAlert && (
                <Modal
                  open={showPlanAlert}
                  maskClosable={false}
                  closable={false}
                  keyboard={false}
                  width={500}
                  centered
                  className="subscription-required-modal"
                  styles={{
                    body: { padding: 0 },
                    header: { display: "none" },
                    footer: { display: "none" },
                  }}
                >
                  <div className="subscription-modal-content">
                    <style>{`
                      .subscription-required-modal .ant-modal-content {
                        border-radius: 20px;
                        overflow: hidden;
                        box-shadow: 0 25px 50px rgba(0, 0, 0, 0.15);
                        border: none;
                      }
                      .subscription-modal-content {
                        background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
                        color: white;
                        position: relative;
                        overflow: hidden;
                      }
                      .subscription-modal-content::before {
                        content: '';
                        position: absolute;
                        top: -50%;
                        right: -50%;
                        width: 200%;
                        height: 200%;
                        background: radial-gradient(circle, rgba(255,255,255,0.1) 0%, transparent 70%);
                        animation: float 6s ease-in-out infinite;
                      }
                      @keyframes float {
                        0%, 100% { transform: translate(0, 0) rotate(0deg); }
                        50% { transform: translate(-20px, -20px) rotate(180deg); }
                      }
                      @keyframes slideInUp {
                        0% { transform: translateY(30px); opacity: 0; }
                        100% { transform: translateY(0); opacity: 1; }
                      }
                      @keyframes pulse {
                        0% { transform: scale(1); }
                        50% { transform: scale(1.05); }
                        100% { transform: scale(1); }
                      }
                      .modal-icon {
                        animation: pulse 2s ease-in-out infinite;
                      }
                      .modal-content-inner {
                        position: relative;
                        z-index: 2;
                        animation: slideInUp 0.6s ease-out;
                      }
                      .subscription-btn {
                        background: linear-gradient(45deg, #ff6b6b, #ee5a24);
                        border: none;
                        border-radius: 50px;
                        padding: 12px 30px;
                        font-weight: 600;
                        transition: all 0.3s ease;
                        box-shadow: 0 8px 25px rgba(255, 107, 107, 0.3);
                      }
                      .subscription-btn:hover {
                        transform: translateY(-2px);
                        box-shadow: 0 12px 35px rgba(255, 107, 107, 0.4);
                      }
                      .feature-item {
                        display: flex;
                        align-items: center;
                        margin-bottom: 12px;
                        animation: slideInUp 0.6s ease-out;
                        animation-fill-mode: both;
                      }
                      .feature-item:nth-child(1) { animation-delay: 0.1s; }
                      .feature-item:nth-child(2) { animation-delay: 0.2s; }
                      .feature-item:nth-child(3) { animation-delay: 0.3s; }
                      .feature-item:nth-child(4) { animation-delay: 0.4s; }
                    `}</style>

                    <div className="modal-content-inner p-6 text-center">
                      {/* Icon */}
                      <div className="mb-4">
                        <div
                          className="d-inline-flex align-items-center justify-content-center bg-white bg-opacity-20 rounded-circle modal-icon"
                          style={{ width: "80px", height: "80px" }}
                        >
                          <i
                            className="fas fa-crown text-white"
                            style={{ fontSize: "2rem" }}
                          ></i>
                        </div>
                      </div>

                      {/* Title */}
                      <h3
                        className="fw-bold mb-3"
                        style={{ fontSize: "1.75rem" }}
                      >
                        Premium Access Required
                      </h3>

                      {/* Description */}
                      <p className="text-white text-opacity-90 mb-4 fs-5">
                        Access advanced PPC management tools, campaign
                        analytics, and Amazon advertising features
                      </p>

                      {/* Features */}
                      <div className="text-start mb-5">
                        <div className="feature-item">
                          <i className="fas fa-check-circle text-success me-3 fs-5"></i>
                          <span>Campaign Management & Analytics</span>
                        </div>
                        <div className="feature-item">
                          <i className="fas fa-check-circle text-success me-3 fs-5"></i>
                          <span>Keyword Research & Targeting</span>
                        </div>
                        <div className="feature-item">
                          <i className="fas fa-check-circle text-success me-3 fs-5"></i>
                          <span>Amazon SP-API Integration</span>
                        </div>
                        <div className="feature-item">
                          <i className="fas fa-check-circle text-success me-3 fs-5"></i>
                          <span>Advanced Reporting & Insights</span>
                        </div>
                      </div>

                      {/* Action Button */}
                      <button
                        className="btn subscription-btn text-white px-5 py-3 fw-bold"
                        onClick={() => {
                          setShowPlanAlert(false);
                          navigate("/subscription-plan");
                        }}
                      >
                        <i className="fas fa-rocket me-2"></i>
                        Choose Your Plan
                      </button>

                      {/* Small text */}
                      {/* <p className="text-white text-opacity-75 mt-3 mb-0 small">
                        Experience smarter Amazon Advertising with powerful
                        insights, campaign automation, and performance tracking{" "}
                      </p> */}
                    </div>
                  </div>
                </Modal>
              )}
              {sidebarToggle && (
                <div
                  onClick={() => setSidebarToggle(false)}
                  style={{
                    background: "#00000033",
                    position: "absolute",
                    inset: 0,
                    zIndex: "100",
                  }}
                />
              )}

              <PageRouter />
            </div>
            <Footer />
          </div>
        </div>
      )}
    </>
  );
};

export default PageIndex;
