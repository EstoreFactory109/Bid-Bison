import React, { useContext, useEffect, useState } from "react";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { DisplayNotification, safeJsonParse } from "../../../../config";
import { Modal } from "antd";
import ChangePlanModal from "./change-plan-modal";
import CancelSubscriptionModal from "./cancel-subscription-modal";
import dayjs from "dayjs";
import { GlobalContext } from "../../../../commonContext";

const TRIAL_DAYS = 14;

const SubscriptionPlan = () => {
  const contextValue = useContext(GlobalContext);
  const [loading, setLoading] = useState(true);
  const [plans, setPlans] = useState([]);
  const [invoices, setInvoices] = useState([]);
  const [selectingPlan, setSelectingPlan] = useState(false);
  const [activePlanDetails, setActivePlanDetails] = useState(null);
  const [hasActivePlan, setHasActivePlan] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [cancelingSubscription, setCancelingSubscription] = useState(false);
  const [cancelReason, setCancelReason] = useState("");
  const [showChangePlan, setShowChangePlan] = useState(false);

  const userData = safeJsonParse(localStorage.getItem("user_data"), {});
  const stripeStatus = userData?.stripe_status;
  const isTrialing = stripeStatus === "trialing";
  const isCanceling = stripeStatus === "canceling";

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
        setPlans(Array.isArray(response?.data) ? response.data : []);
      } else {
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to load subscription plans"
        );
      }
    } catch (error) {
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while loading subscription plans"
      );
      console.error("Error fetching subscription plans:", error);
    } finally {
      setLoading(false);
    }
  };

  const GetInvoices = async () => {
    try {
      const response = await MakeApiCall(
        "subscription/invoices",
        "get",
        null,
        true
      );
      if (response?.status) {
        const raw = response?.data;
        const list = Array.isArray(raw)
          ? raw
          : Array.isArray(raw?.data)
          ? raw.data
          : [];
        setInvoices(list);
      }
    } catch (error) {
      console.error("Error fetching invoices:", error);
    }
  };

  const openChangePlanModal = async () => {
    await GetSubscriptionPlans();
    setShowChangePlan(true);
  };

  const CheckCurrentSubscription = async () => {
    try {
      setLoading(true);
      const response = await MakeApiCall(
        "subscription/details",
        "get",
        null,
        true
      );

      if (response?.status) {
        const data = response?.data || {};
        if (!data?.has_active_plan) {
          setHasActivePlan(false);
          setActivePlanDetails(null);
          await GetSubscriptionPlans();
          return;
        }

        setHasActivePlan(true);
        setActivePlanDetails(data);
        const localUserData = safeJsonParse(localStorage.getItem("user_data"), {});
        const mergedUser = {
          ...(data?.user_data || {}),
          login_source: localUserData?.login_source,
        };
        contextValue?.updateCommonGlobalVal({
          user_data: JSON.stringify(mergedUser),
        });
        localStorage.setItem("user_data", JSON.stringify(mergedUser));
        await GetInvoices();
      } else {
        DisplayNotification(
          "error",
          "Error",
          response?.message || "Failed to load subscription details"
        );
      }
    } catch (error) {
      DisplayNotification(
        "error",
        "Error",
        "Something went wrong while loading subscription details"
      );
      console.error("Error fetching subscription details:", error);
    } finally {
      setLoading(false);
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
              trial_days: TRIAL_DAYS,
            },
            true
          );

          if (response?.status) {
            DisplayNotification(
              "success",
              "Success",
              response?.message || "Plan selected successfully"
            );
            if (response?.data?.checkout_url) {
              window.location.href = response.data.checkout_url;
            }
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
              : true,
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
        const localUserData = safeJsonParse(localStorage.getItem("user_data"), {});
        const mergedUser = {
          ...(response?.data?.user_data || {}),
          login_source: localUserData?.login_source,
        };
        contextValue?.updateCommonGlobalVal({
          user_data: JSON.stringify(mergedUser),
        });
        localStorage.setItem("user_data", JSON.stringify(mergedUser));
        setShowCancelModal(false);
        setCancelReason("");
        await CheckCurrentSubscription();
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

  const formatInvoiceAmount = (invoice) => {
    const amount = invoice?.amount_paid ?? invoice?.total ?? 0;
    const currency = (invoice?.currency || "usd").toUpperCase();
    const value = (amount / 100).toFixed(2);
    return currency === "USD" ? `$${value}` : `${value} ${currency}`;
  };

  const planIcon = (name) => {
    if (name === "Yearly") return "fa-crown";
    if (name === "Monthly") return "fa-star";
    return "fa-rocket";
  };

  return (
    <div className="subscription-billing-page">
      <div className="billing-hero">
        <div className="billing-hero-inner text-center">
          <div className="billing-logo-pill mb-4">
            <img
              src="/assets/media/bidbison_logo.png"
              alt="Bid Bison"
              height={28}
            />
          </div>
          <h1 className="billing-hero-title">Manage Your Plan &amp; Billing</h1>
          <p className="billing-hero-subtitle">
            {hasActivePlan
              ? "View your subscription, billing details, and payment history."
              : "Choose a plan to unlock campaign management, analytics, and Amazon advertising tools."}
          </p>
          {isTrialing && (
            <span className="billing-trial-pill">
              {TRIAL_DAYS} day free trial available
            </span>
          )}
        </div>
      </div>

      {loading ? (
        <div className="d-flex justify-content-center py-10">
          <div className="spinner-border text-primary" role="status">
            <span className="visually-hidden">Loading...</span>
          </div>
        </div>
      ) : (
        <>
          {isCanceling && hasActivePlan && (
            <div className="alert alert-warning billing-alert mb-6" role="alert">
              <div className="d-flex align-items-start gap-3">
                <i className="fas fa-exclamation-triangle mt-1" />
                <div>
                  <div className="fw-bold mb-1">Plan cancellation scheduled</div>
                  <div className="billing-alert-text">
                    Your plan stays active until{" "}
                    {dayjs(
                      activePlanDetails?.subscription_details?.current_period_end *
                        1000
                    ).format("MMM DD, YYYY")}{" "}
                    and will cancel at the end of that period.
                  </div>
                </div>
              </div>
            </div>
          )}

          {hasActivePlan ? (
            <section className="billing-section">
              <h2 className="billing-section-title">Current Subscription</h2>
              <div className="billing-active-card">
                <div className="billing-active-card-header">
                  <div className="billing-active-icon">
                    <i className="fas fa-check-circle" />
                  </div>
                  <div>
                    <h3 className="billing-active-name mb-1">
                      {activePlanDetails?.plan_name || "Active Plan"}
                    </h3>
                    <p className="billing-active-meta mb-0">
                      {activePlanDetails?.description || "Your current plan"}
                    </p>
                  </div>
                  <span className="billing-status-badge ms-auto">
                    {activePlanDetails?.status || "Active"}
                  </span>
                </div>
                <div className="billing-active-grid">
                  <div>
                    <span className="billing-label">Start date</span>
                    <span className="billing-value">
                      {dayjs(
                        activePlanDetails?.subscription_details
                          ?.current_period_start * 1000
                      ).format("MMM DD, YYYY")}
                    </span>
                  </div>
                  <div>
                    <span className="billing-label">Next billing</span>
                    <span className="billing-value">
                      {dayjs(activePlanDetails?.next_billing_date).format(
                        "MMM DD, YYYY"
                      )}
                    </span>
                  </div>
                  {activePlanDetails?.price && (
                    <div>
                      <span className="billing-label">Price</span>
                      <span className="billing-value billing-value-price">
                        {activePlanDetails.price}
                      </span>
                    </div>
                  )}
                  {activePlanDetails?.billing_interval && (
                    <div>
                      <span className="billing-label">Billing cycle</span>
                      <span className="billing-value">
                        {activePlanDetails.billing_interval}
                      </span>
                    </div>
                  )}
                </div>
                {!isCanceling && (
                  <div className="billing-active-actions">
                    <button
                      type="button"
                      className="btn btn-light billing-btn-secondary"
                      onClick={openChangePlanModal}
                    >
                      <i className="fas fa-cog me-2" />
                      Change Plan
                    </button>
                    <button
                      type="button"
                      className="btn btn-danger billing-btn-danger"
                      onClick={() => setShowCancelModal(true)}
                    >
                      <i className="fas fa-times me-2" />
                      Cancel Subscription
                    </button>
                  </div>
                )}
              </div>
            </section>
          ) : (
            <section className="billing-section">
              <h2 className="billing-section-title">
                {isTrialing ? "Upgrade Before Trial Ends" : "Choose Your Plan"}
              </h2>
              {!hasActivePlan && (
                <div className="billing-trial-banner mb-5">
                  <div className="d-flex align-items-center flex-wrap gap-3">
                    <i className="fas fa-star billing-trial-star" />
                    <div className="flex-grow-1">
                      <div className="fw-bold">Try {TRIAL_DAYS} days for free</div>
                      <div className="billing-trial-banner-sub">
                        Start your trial and access all premium features.
                      </div>
                    </div>
                  </div>
                </div>
              )}
              {plans?.length > 0 ? (
                <div className="row g-4 justify-content-center">
                  {plans.map((plan, index) => (
                    <div
                      key={plan?.stripe_price_id || index}
                      className="col-lg-5 col-md-6"
                    >
                      <div className="billing-plan-card h-100">
                        <div className="billing-plan-icon-wrap">
                          <i className={`fas ${planIcon(plan?.name)}`} />
                        </div>
                        <h3 className="billing-plan-name">
                          {plan?.name || `Plan ${index + 1}`}
                        </h3>
                        <div className="billing-plan-price">
                          {plan?.formatted_price || "—"}
                        </div>
                        <p className="billing-plan-interval">
                          {plan?.billing_interval_description ||
                            "Per billing period"}
                        </p>
                        {plan?.features?.length > 0 && (
                          <ul className="billing-plan-features">
                            {plan.features.map((feature, fi) => (
                              <li key={fi}>
                                <i className="fas fa-check" />
                                <span>{feature}</span>
                              </li>
                            ))}
                          </ul>
                        )}
                        <button
                          type="button"
                          className="btn btn-primary billing-plan-cta w-100"
                          onClick={() => handleSelectPlan(plan)}
                          disabled={selectingPlan}
                        >
                          {selectingPlan ? (
                            <>
                              <span
                                className="spinner-border spinner-border-sm me-2"
                                role="status"
                              />
                              Processing...
                            </>
                          ) : (
                            <>
                              Upgrade to {plan?.name || "Plan"}
                              <i className="fas fa-arrow-right ms-2" />
                            </>
                          )}
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="billing-empty text-center py-8">
                  <p className="mb-2">No subscription plans available</p>
                  <p className="billing-empty-sub mb-0">
                    Please contact support for assistance.
                  </p>
                </div>
              )}
            </section>
          )}

          {hasActivePlan && (
            <section className="billing-section">
              <h2 className="billing-section-title">Payment History</h2>
              <div className="billing-history-card">
                {invoices?.length > 0 ? (
                  invoices.map((invoice, idx) => (
                    <div className="billing-history-row" key={invoice?.id || idx}>
                      <div className="billing-history-icon">
                        <i className="fas fa-receipt" />
                      </div>
                      <div className="billing-history-info flex-grow-1">
                        <div className="billing-history-title">
                          Subscription Payment
                        </div>
                        <div className="billing-history-date">
                          {invoice?.created
                            ? dayjs(invoice.created * 1000).format(
                                "MMM DD, YYYY"
                              )
                            : "—"}
                          {invoice?.number ? ` · ${invoice.number}` : ""}
                        </div>
                      </div>
                      <div className="billing-history-amount text-end me-4">
                        <div className="fw-bold">{formatInvoiceAmount(invoice)}</div>
                        <span
                          className={`billing-invoice-status ${
                            invoice?.status === "paid"
                              ? "billing-invoice-status--paid"
                              : ""
                          }`}
                        >
                          {invoice?.status === "paid" ? "Paid" : invoice?.status || "—"}
                        </span>
                      </div>
                      {(invoice?.hosted_invoice_url || invoice?.invoice_pdf) && (
                        <a
                          href={
                            invoice.hosted_invoice_url || invoice.invoice_pdf
                          }
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-sm billing-invoice-btn"
                        >
                          Invoice
                        </a>
                      )}
                    </div>
                  ))
                ) : (
                  <div className="billing-empty py-6 text-center">
                    <p className="mb-0">No payment history yet</p>
                  </div>
                )}
              </div>
            </section>
          )}

          <section className="billing-section billing-support-section text-center">
            <h2 className="billing-section-title">Need Help with Your Plan?</h2>
            <p className="billing-support-text">
              Our support team can help with billing, upgrades, and account
              questions.
            </p>
            <a
              href="mailto:support@bidbison.com"
              className="btn btn-primary billing-support-btn"
            >
              Contact Support
              <i className="fas fa-arrow-right ms-2" />
            </a>
          </section>
        </>
      )}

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
    </div>
  );
};

export default SubscriptionPlan;
