import React, { useContext, useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification } from "../../../../config";
import { Modal, Select } from "antd";
import ChangePlanModal from "./change-plan-modal";
import CancelSubscriptionModal from "./cancel-subscription-modal";
import dayjs from "dayjs";
import { GlobalContext } from "../../../../commonContext";

const SubscriptionPlan = () => {
  const contextValue = useContext(GlobalContext);
  const [loading, setLoading] = useState(true);
  const [plans, setPlans] = useState([]);
  const [selectingPlan, setSelectingPlan] = useState(false);
  const [activePlanDetails, setActivePlanDetails] = useState({});
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelingSubscription, setCancelingSubscription] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [showChangePlan, setShowChangePlan] = useState(false);

  useEffect(() => {
    CheckCurrentSubscription();
  }, []);

  const GetSubscriptionPlans = async () => {
    try {
      setLoading(true);
      const response = await MakeApiCall(
        "subscription/plans",
        "get",
        null,
        true
      );

      if (response?.status) {
        setPlans(response?.data || []);
        setLoading(false);
      } else {
        setLoading(false);
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to load subscription plans"
        );
      }
    } catch (error) {
      setLoading(false);
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while loading subscription plans"
      );
      console.error("Error fetching subscription plans:", error);
    }
  };
  const openChangePlanModal = async () => {
    await GetSubscriptionPlans();
    setShowChangePlan(true);
  };
  const CheckCurrentSubscription = async () => {
    try {
      const response = await MakeApiCall(
        "subscription/current-subscription",
        "get",
        null,
        true
      );

      if (response?.status) {
        if (!response?.data?.has_active_plan) {
          GetSubscriptionPlans();
        } else {
          setActivePlanDetails(response?.data);
          const localUserData = JSON.parse(localStorage.getItem("user_data"));
          const userData = {
            ...response?.data?.user_data,
            login_source: localUserData?.login_source,
          };
          contextValue?.updateCommonGlobalVal({
            user_data: JSON.stringify(userData),
          });
          localStorage.setItem("user_data", JSON.stringify(userData));

          setLoading(false);
          DisplayNotification(
            "success",
            "Success",
            "Current subscription loaded successfully"
          );
        }
      } else {
        setLoading(false);
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to load subscription details"
        );
      }
    } catch (error) {
      setLoading(false);
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while loading subscription details"
      );
      console.error("Error fetching subscription details:", error);
    }
  };
  const handleSelectPlan = async (plan) => {
    Modal.confirm({
      title: "Confirm Plan Selection",
      content: `Are you sure you want to select the "${plan?.name}" plan?`,
      okText: "Yes, Select Plan",
      cancelText: "Cancel",
      onOk: async () => {
        try {
          setSelectingPlan(true);
          const response = await MakeApiCall(
            "subscription/select-plan",
            "post",
            {
              plan_id: plan?.stripe_price_id,
              trial_days: 14,
            },
            true
          );

          if (response?.status) {
            DisplayNotification(
              "success",
              "Success",
              response?.message || "Plan selected successfully"
            );
            window.location.href = response?.data?.checkout_url;
            // window.open(response?.data?.checkout_url, "_blank");
          } else {
            DisplayNotification(
              "error",
              "Error",
              response?.message || "Failed to select plan"
            );
          }
        } catch (error) {
          DisplayNotification(
            "error",
            "Error",
            "Something went wrong while selecting the plan"
          );
          console.error("Error selecting plan:", error);
        } finally {
          setSelectingPlan(false);
        }
      },
    });
  };
  const handleChangePlan = async (plan) => {
    try {
      setSelectingPlan(true);

      const billingInterval =
        activePlanDetails?.subscription_details?.billing_interval || "";

      const response = await MakeApiCall(
        "subscription/change-plan",
        "post",
        {
          new_plan_id: plan?.stripe_price_id || "",
          billing_interval: billingInterval,
          prorate: false,
        },
        true
      );

      if (response?.status) {
        DisplayNotification(
          "success",
          "Success",
          response?.message || "Plan changed successfully"
        );
        setShowChangePlan(false);
        await CheckCurrentSubscription();
      } else {
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to change plan"
        );
      }
    } catch (error) {
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while changing the plan"
      );
      console.error("Error changing plan:", error);
    } finally {
      setSelectingPlan(false);
    }
  };
  const handleCancelSubscription = async () => {
    if (!cancelReason) {
      DisplayNotification(
        "error",
        "Error",
        "Please select a reason for cancellation"
      );
      return;
    }

    try {
      setCancelingSubscription(true);
      const response = await MakeApiCall(
        "subscription/cancel-subscription",
        "post",
        {
          subscription_id:
            activePlanDetails?.subscription_details?.stripe_subscription_id,
          cancel_at_period_end:
            activePlanDetails?.subscription_details?.status === "trialing"
              ? false
              : true, // false - if trial otherwise true
          reason: cancelReason,
        },
        true
      );

      if (response?.status) {
        DisplayNotification(
          "success",
          "Success",
          response?.message || "Subscription cancelled successfully"
        );
        const localUserData = JSON.parse(localStorage.getItem("user_data"));
        const userData = {
          ...response?.data?.user_data,
          login_source: localUserData?.login_source,
        };
        contextValue?.updateCommonGlobalVal({
          user_data: JSON.stringify(userData),
        });
        localStorage.setItem("user_data", JSON.stringify(userData));

        setShowCancelModal(false);
        setCancelReason("");
        // Refresh subscription details
        CheckCurrentSubscription();
        // GetSubscriptionPlans();
        setActivePlanDetails({});
      } else {
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to cancel subscription"
        );
      }
    } catch (error) {
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while cancelling subscription"
      );
      console.error("Error cancelling subscription:", error);
    } finally {
      setCancelingSubscription(false);
    }
  };

  const cancelReasons = [
    "Switching to different service",
    "Too expensive",
    "Not using the service enough",
    "Found a better alternative",
    "Temporary pause",
    "Service doesn't meet expectations",
    "Technical issues",
    "Other",
  ];

  return (
    <React.Fragment>
      <style>{`
        .cancel-sub-btn .fa-times {
          transition: transform 0.3s ease;
          display: inline-block;
          transform-origin: 50% 50%;
          width: 1em;
          height: 1em;
          line-height: 1em;
          vertical-align: middle;
        }
        .cancel-sub-btn:hover .fa-times {
          transform: rotate(180deg);
        }
        @keyframes fadeInUpSoft {
          0% { opacity: 0; transform: translateY(6px); }
          100% { opacity: 1; transform: translateY(0); }
        }
        @keyframes gentlePulse {
          0% { transform: scale(1); }
          50% { transform: scale(1.06); }
          100% { transform: scale(1); }
        }
        .alert-soft-animate {
          animation: fadeInUpSoft 420ms ease-out both;
          box-shadow: 0 8px 24px rgba(255, 193, 7, 0.12);
          border-left: 4px solid rgba(255, 193, 7, 0.7);
          transition: transform 200ms ease, box-shadow 200ms ease;
        }
        .alert-soft-animate:hover {
          transform: translateY(-2px);
          box-shadow: 0 12px 28px rgba(255, 193, 7, 0.16);
        }
        .icon-pulse {
          animation: gentlePulse 1.8s ease-in-out infinite;
        }
      `}</style>
      <div className="row mt-0 gy-7 g-xl-7">
        <div className="col-xl-12">
          <div className="card card-flush h-lg-100 mb-5 mb-xl-5">
            <div className="card-header border-0">
              <div className="card-title m-0">
                <h3 className="fw-bold m-0">Subscription Plans</h3>
              </div>
            </div>
            <div className="card-body border-top border-top-dashed p-9">
              {loading && Object.keys(activePlanDetails).length === 0 ? (
                <div className="d-flex justify-content-center">
                  <div className="spinner-border text-primary" role="status">
                    <span className="visually-hidden">Loading...</span>
                  </div>
                </div>
              ) : Object.keys(activePlanDetails?.subscription_details || {})
                  ?.length > 0 ? (
                <div>
                  {activePlanDetails?.user_data?.stripe_status ===
                    "canceling" && (
                    <div className="alert alert-warning  mb-6" role="alert">
                      <div className="d-flex align-items-center">
                        <i className="fas fa-exclamation-triangle me-3 text-warning"></i>
                        <div className="fw-bold">
                          Plan cancellation scheduled
                        </div>
                      </div>

                      <div>
                        <div className="text-muted">
                          Your current plan will remain active until{" "}
                          {dayjs(
                            activePlanDetails?.subscription_details
                              ?.current_period_end * 1000
                          )?.format("MMM DD, YYYY") || "N/A"}
                          . It is scheduled to be canceled at the end of this
                          billing period.
                        </div>
                      </div>
                    </div>
                  )}
                  <div className="row justify-content-center">
                    <div className="col-lg-8 col-xl-6">
                      <div className="card border-success border-2">
                        <div className="card-header bg-success bg-opacity-10 border-success">
                          <div className="d-flex align-items-center">
                            <div className="symbol symbol-40px me-3">
                              <div className="symbol-label bg-success">
                                <i className="fas fa-check-circle text-white fs-2"></i>
                              </div>
                            </div>
                            <div>
                              <h4 className="fw-bold text-success mb-1">
                                Active Subscription
                              </h4>
                              <p className="text-muted mb-0">
                                Your current plan details
                              </p>
                            </div>
                          </div>
                        </div>
                        <div className="card-body p-6">
                          <div className="row g-4">
                            <div className="col-md-6">
                              <div className="d-flex flex-column">
                                <span className="text-muted fs-7 fw-semibold mb-1">
                                  Plan Name
                                </span>
                                <span className="fs-5 fw-bold text-gray-800">
                                  {activePlanDetails?.plan_name || "N/A"}
                                </span>
                              </div>
                            </div>
                            <div className="col-md-6">
                              <div className="d-flex flex-column">
                                <span className="text-muted fs-7 fw-semibold mb-1">
                                  Status
                                </span>
                                <span
                                  className="badge badge-success fs-7 fw-bold py-3"
                                  style={{ width: "fit-content" }}
                                >
                                  {activePlanDetails?.status || "Active"}
                                </span>
                              </div>
                            </div>
                            <div className="col-md-6">
                              <div className="d-flex flex-column">
                                <span className="text-muted fs-7 fw-semibold mb-1">
                                  Start Date
                                </span>
                                <span className="fs-6 fw-semibold text-gray-700">
                                  {dayjs(
                                    activePlanDetails?.subscription_details
                                      ?.current_period_start * 1000
                                  )?.format("MMM DD, YYYY") || "N/A"}
                                </span>
                              </div>
                            </div>
                            <div className="col-md-6">
                              <div className="d-flex flex-column">
                                <span className="text-muted fs-7 fw-semibold mb-1">
                                  Next Billing
                                </span>
                                <span className="fs-6 fw-semibold text-gray-700">
                                  {dayjs(
                                    activePlanDetails?.next_billing_date
                                  )?.format("MMM DD, YYYY")}
                                </span>
                              </div>
                            </div>
                            {activePlanDetails?.price && (
                              <div className="col-md-6">
                                <div className="d-flex flex-column">
                                  <span className="text-muted fs-7 fw-semibold mb-1">
                                    Price
                                  </span>
                                  <span className="fs-4 fw-bold text-primary">
                                    {activePlanDetails?.price}
                                  </span>
                                </div>
                              </div>
                            )}
                            {activePlanDetails?.billing_interval && (
                              <div className="col-md-6">
                                <div className="d-flex flex-column">
                                  <span className="text-muted fs-7 fw-semibold mb-1">
                                    Billing Cycle
                                  </span>
                                  <span className="fs-6 fw-semibold text-gray-700">
                                    {activePlanDetails?.billing_interval}
                                  </span>
                                </div>
                              </div>
                            )}
                          </div>

                          {activePlanDetails?.description && (
                            <div className="mt-4 pt-4 border-top">
                              <span className="text-muted fs-7 fw-semibold mb-2 d-block">
                                Description
                              </span>
                              <p className="text-gray-600 mb-0">
                                {activePlanDetails?.description}
                              </p>
                            </div>
                          )}
                          {JSON.parse(localStorage.getItem("user_data"))
                            ?.stripe_status !== "canceling" && (
                            <div className="mt-4 pt-4 border-top">
                              <div className="d-flex justify-content-between align-items-center">
                                <div></div>
                                <div className="text-end">
                                  <button
                                    className="btn btn-sm me-2"
                                    onClick={openChangePlanModal}
                                  >
                                    <i className="fas fa-cog me-2" />
                                    Change Plan
                                  </button>

                                  <button
                                    className="btn btn-danger btn-sm cancel-sub-btn"
                                    onClick={() => setShowCancelModal(true)}
                                  >
                                    <i
                                      className="fas fa-times me-2"
                                      style={{}}
                                    />
                                    Cancel Subscription
                                  </button>
                                </div>
                              </div>
                            </div>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </div>
              ) : plans?.length > 0 &&
                Object.keys(activePlanDetails?.subscription_details || {})
                  .length === 0 ? (
                <div className="row">
                  {plans?.map((plan, index) => (
                    <div key={index} className="col-lg-3 col-md-4 mb-4">
                      <div
                        className="card h-100 shadow-lg border-0 position-relative overflow-hidden"
                        style={{
                          background:
                            "linear-gradient(135deg,rgb(240, 98, 90) 0%,rgb(128, 86, 84) 100%)",
                          borderRadius: "20px",
                          transition: "all 0.3s ease",
                          transform: "translateY(0)",
                        }}
                        onMouseEnter={(e) => {
                          const button =
                            e.currentTarget.querySelector(".plan-select-btn");
                          if (button) {
                            button.style.transform = "scale(1.05)";
                            button.style.boxShadow =
                              "0 8px 25px rgba(0,0,0,0.2)";
                          }
                        }}
                        onMouseLeave={(e) => {
                          const button =
                            e.currentTarget.querySelector(".plan-select-btn");
                          if (button) {
                            button.style.transform = "scale(1)";
                            button.style.boxShadow =
                              "0 4px 15px rgba(0,0,0,0.1)";
                          }
                        }}
                      >
                        {/* Decorative background elements */}
                        <div
                          className="position-absolute top-0 end-0"
                          style={{ opacity: 0.1 }}
                        >
                          <div
                            className="bg-white rounded-circle"
                            style={{
                              width: "100px",
                              height: "100px",
                              transform: "translate(30px, -30px)",
                            }}
                          ></div>
                        </div>
                        <div
                          className="position-absolute bottom-0 start-0"
                          style={{ opacity: 0.1 }}
                        >
                          <div
                            className="bg-white rounded-circle"
                            style={{
                              width: "60px",
                              height: "60px",
                              transform: "translate(-20px, 20px)",
                            }}
                          ></div>
                        </div>

                        <div className="card-body text-center p-5 position-relative">
                          {/* Plan Badge */}
                          <div className="mb-4">
                            <span className="badge bg-white bg-opacity-20 text-white px-3 py-2 rounded-pill fs-6 fw-semibold">
                              {plan?.name === "Yearly"
                                ? "Most Popular"
                                : plan?.name === "Monthly"
                                ? "Recommended"
                                : "Basic"}
                            </span>
                          </div>

                          {/* Plan Icon */}
                          <div className="mb-4">
                            <div
                              className="bg-white bg-opacity-20 rounded-circle d-inline-flex align-items-center justify-content-center"
                              style={{ width: "80px", height: "80px" }}
                            >
                              <i
                                className={`fas ${
                                  plan?.name === "Yearly"
                                    ? "fa-crown"
                                    : plan?.name === "Monthly"
                                    ? "fa-star"
                                    : "fa-rocket"
                                } text-white fs-2`}
                              ></i>
                            </div>
                          </div>

                          <h4 className="card-title fw-bold text-white mb-3 fs-2">
                            {plan?.name || `Plan ${index + 1}`}
                          </h4>

                          <div className="mb-4">
                            <div className="fs-1 fw-bold text-white mb-1">
                              {plan?.formatted_price || "$0"}
                            </div>
                            <p className="text-white text-opacity-75 mb-0 fs-6">
                              {plan?.billing_interval_description ||
                                "No description available"}
                            </p>
                          </div>

                          {plan?.features && (
                            <div className="mb-4">
                              <ul className="list-unstyled">
                                {plan?.features?.map(
                                  (feature, featureIndex) => (
                                    <li
                                      key={featureIndex}
                                      className="mb-3 d-flex align-items-center justify-content-center"
                                    >
                                      <div
                                        className="bg-white bg-opacity-20 rounded-circle d-flex align-items-center justify-content-center me-3"
                                        style={{
                                          width: "24px",
                                          height: "24px",
                                        }}
                                      >
                                        <i className="fas fa-check text-white fs-6"></i>
                                      </div>
                                      <span className="text-white text-opacity-90">
                                        {feature}
                                      </span>
                                    </li>
                                  )
                                )}
                              </ul>
                            </div>
                          )}

                          <button
                            className="btn btn-light btn-lg px-4 py-3 fw-bold rounded-pill shadow-sm plan-select-btn"
                            style={{
                              background:
                                "linear-gradient(45deg, #ffffff, #f8f9fa)",
                              border: "none",
                              transition: "all 0.3s ease",
                            }}
                            onClick={() => handleSelectPlan(plan)}
                            disabled={selectingPlan}
                            onMouseEnter={(e) => {
                              e.currentTarget.style.transform = "scale(1.05)";
                              e.currentTarget.style.boxShadow =
                                "0 8px 25px rgba(0,0,0,0.2)";
                            }}
                            onMouseLeave={(e) => {
                              e.currentTarget.style.transform = "scale(1)";
                              e.currentTarget.style.boxShadow =
                                "0 4px 15px rgba(0,0,0,0.1)";
                            }}
                          >
                            {selectingPlan ? (
                              <>
                                <span
                                  className="spinner-border spinner-border-sm me-2"
                                  role="status"
                                ></span>
                                Selecting...
                              </>
                            ) : (
                              <>
                                <i className="fas fa-arrow-right me-2"></i>
                                Select Plan
                              </>
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="text-center">
                  <div className="fs-3 text-muted mb-3">
                    No subscription plans available
                  </div>
                  <p className="text-muted">
                    Please contact support for more information.
                  </p>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
      {/* Change Plan Modal */}
      <ChangePlanModal
        open={showChangePlan}
        onClose={() => setShowChangePlan(false)}
        plans={plans}
        onSelectPlan={handleChangePlan}
        selectingPlan={selectingPlan}
        currentPlan={activePlanDetails}
      />
      <CancelSubscriptionModal
        open={showCancelModal}
        onClose={() => {
          setShowCancelModal(false);
          setCancelReason("");
        }}
        cancelReason={cancelReason}
        onChangeCancelReason={setCancelReason}
        canceling={cancelingSubscription}
        onSubmit={handleCancelSubscription}
        cancelReasons={cancelReasons}
      />
    </React.Fragment>
  );
};

export default SubscriptionPlan;
