import React from "react";
import { Modal } from "antd";
import dayjs from "dayjs";

const intervalLabel = (interval) =>
  interval === "year" ? "Yearly" : interval === "month" ? "Monthly" : interval;

const ChangePlanModal = ({
  open,
  onClose,
  plans,
  onSelectPlan,
  selectingPlan,
  currentPlan,
}) => {
  const currentInterval =
    currentPlan?.subscription_details?.billing_interval || currentPlan?.billing_interval;

  const handleConfirmSelect = (plan) => {
    const switchesInterval =
      !!currentInterval && !!plan?.billing_interval && plan.billing_interval !== currentInterval;
    Modal.confirm({
      title: "Confirm Plan Change",
      content: (
        <div>
          <div className="mb-2">
            Are you sure you want to switch to the plan:
            <strong> {plan?.name} ({intervalLabel(plan?.billing_interval)})</strong>?
          </div>
          {plan?.formatted_price && (
            <div className="text-muted">Price: {plan.formatted_price}</div>
          )}
          {switchesInterval && (
            <div className="text-muted mt-2">
              Your billing cycle changes to {intervalLabel(plan.billing_interval).toLowerCase()} starting
              today. Unused time on your current plan is credited against the new price.
            </div>
          )}
        </div>
      ),
      okText: "Yes, Switch Plan",
      cancelText: "No, Keep Current",
      onOk: () => onSelectPlan(plan),
    });
  };
  return (
    <Modal
      title="Change Plan"
      open={open}
      onCancel={onClose}
      footer={null}
      width={900}
    >
      {currentPlan && (
        <div
          className="mb-5 p-5 rounded position-relative overflow-hidden"
          style={{
            background:
              "linear-gradient(135deg, var(--color-primary) 0%, var(--color-primary-active) 100%)",
            color: "#fff",
          }}
        >
          <div
            className="position-absolute"
            style={{
              right: "-40px",
              top: "-40px",
              width: "180px",
              height: "180px",
              background: "rgba(255,255,255,0.08)",
              borderRadius: "50%",
              filter: "blur(0.5px)",
            }}
          ></div>
          <div
            className="position-absolute"
            style={{
              left: "-30px",
              bottom: "-30px",
              width: "120px",
              height: "120px",
              background: "rgba(255,255,255,0.06)",
              borderRadius: "50%",
            }}
          ></div>

          <div className="d-flex flex-wrap align-items-center justify-content-between">
            <div className="d-flex align-items-center mb-4 mb-md-0">
              <div
                className="d-inline-flex align-items-center justify-content-center me-4"
                style={{
                  width: "56px",
                  height: "56px",
                  borderRadius: "50%",
                  background: "rgba(255,255,255,0.15)",
                }}
              >
                <i className="fas fa-crown fs-2 text-white"></i>
              </div>
              <div>
                <div className="d-flex align-items-center flex-wrap">
                  <div className="fs-4 fw-bold me-3">
                    {currentPlan?.plan_name || "N/A"}
                  </div>
                  <span className="badge bg-white text-dark fw-semibold">
                    Active
                  </span>
                </div>
                <div className="text-white-50">
                  {currentPlan?.description || "Your current subscription plan"}
                </div>
              </div>
            </div>

            <div className="d-flex flex-wrap gap-3">
              <div
                className="px-4 py-3 rounded"
                style={{ background: "rgba(255,255,255,0.12)" }}
              >
                <div className="text-white-50 fs-8">Billing</div>
                <div className="fs-6 fw-semibold">
                  {intervalLabel(currentInterval) || "-"}
                </div>
              </div>
              <div
                className="px-4 py-3 rounded"
                style={{ background: "rgba(255,255,255,0.12)" }}
              >
                <div className="text-white-50 fs-8">Next Billing</div>
                <div className="fs-6 fw-semibold">
                  {dayjs(currentPlan?.next_billing_date)?.format(
                    "MMM DD, YYYY"
                  )}
                </div>
              </div>
              {currentPlan?.price && (
                <div
                  className="px-4 py-3 rounded"
                  style={{ background: "rgba(255,255,255,0.12)" }}
                >
                  <div className="text-white-50 fs-8">Price</div>
                  <div className="fs-6 fw-bold">{currentPlan?.price}</div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {!plans || plans.length === 0 ? (
        <div className="text-center py-10">
          <div className="spinner-border text-primary" role="status">
            <span className="visually-hidden">Loading...</span>
          </div>
        </div>
      ) : (
        <div className="row p-10">
          {plans
            ?.filter((plan) => plan?.stripe_price_id !== currentPlan?.plan_id)
            ?.map((plan, index) => (
              <div key={index} className="col-lg-4 col-md-6 mb-4">
                <div
                  className="card h-100 shadow-lg border-0 position-relative overflow-hidden"
                  style={{
                    background: "var(--color-primary)",
                    borderRadius: "16px",
                    transition: "box-shadow 0.2s, transform 0.2s",
                  }}
                  onMouseEnter={(e) => {
                    // e.currentTarget.style.transform = "translateY(-10px)";
                    // e.currentTarget.style.boxShadow =
                    //   "0 20px 40px rgba(0,0,0,0.15)";
                    // Animate the button inside the card
                    const button =
                      e.currentTarget.querySelector(".plan-select-btn");
                    if (button) {
                      button.style.transform = "scale(1.05)";
                      button.style.boxShadow = "0 8px 25px rgba(0,0,0,0.2)";
                    }
                  }}
                  onMouseLeave={(e) => {
                    // e.currentTarget.style.transform = "translateY(0)";
                    // e.currentTarget.style.boxShadow =
                    //   "0 10px 30px rgba(0,0,0,0.1)";
                    // Reset the button animation
                    const button =
                      e.currentTarget.querySelector(".plan-select-btn");
                    if (button) {
                      button.style.transform = "scale(1)";
                      button.style.boxShadow = "0 4px 15px rgba(0,0,0,0.1)";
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
                        {plan?.billing_interval === "year"
                          ? "Yearly · 2 months free"
                          : "Monthly"}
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
                            plan?.billing_interval === "year" ? "fa-crown" : "fa-rocket"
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
                          {plan?.features?.map((feature, featureIndex) => (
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
                          ))}
                        </ul>
                      </div>
                    )}

                    <button
                      className="btn btn-light btn-lg px-4 py-3 fw-bold rounded-pill shadow-sm plan-select-btn"
                      style={{
                        background: "rgba(255, 255, 255, 0.92)",
                        color: "var(--color-primary)",
                        border: "none",
                        transition: "all 0.3s ease",
                      }}
                      onClick={() => handleConfirmSelect(plan)}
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
      )}
    </Modal>
  );
};

export default ChangePlanModal;
