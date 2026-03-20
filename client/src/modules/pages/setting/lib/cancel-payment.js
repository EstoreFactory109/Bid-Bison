import React from "react";
import { useNavigate } from "react-router-dom";

const CancelPayment = () => {
  const navigate = useNavigate();
  const handleGoToPlans = () =>
    navigate("/subscription-plan", { replace: true });
  const handleGoToDashboard = () => navigate("/dashboard", { replace: true });
  const handleContactSupport = () => {
    window.location.href =
      "mailto:support@bidbison.com?subject=Checkout%20Cancelled&body=Hi%20Support%2C%0A%0AI cancelled my checkout and need assistance.%20Please%20help.%0A%0AThanks.";
  };

  const sadImageSrc = "/assets/media/sad.png";

  return (
    <div id="kt_content_container" className="container-fluid">
      <style>{`
        .cancel-checkout-card {
          border: 1px dashed rgba(220, 53, 69, 0.35);
          box-shadow: 0 10px 30px rgba(220,53,69,0.08);
          transition: transform .2s ease, box-shadow .2s ease;
        }
        .cancel-checkout-card:hover {
          transform: translateY(-2px);
          box-shadow: 0 16px 40px rgba(220,53,69,0.12);
        }
        .icon-circle {
          width: 70px; height: 70px;
        }
        .btn-ghost {
          background: linear-gradient(45deg, #ffffff, #f8f9fa);
          border: 1px solid #e9ecef;
        }
      `}</style>

      <div className="row justify-content-center mt-10">
        <div className="col-xl-7 col-lg-8 col-md-10">
          <div className="card cancel-checkout-card border-danger">
            <div className="card-body p-10 text-center">
              <div className="d-flex justify-content-center mb-6">
                <div className="symbol symbol-70px">
                  <div className="symbol-label bg-danger bg-opacity-10 d-flex align-items-center justify-content-center rounded-circle icon-circle">
                    <i className="fas fa-times text-danger fs-2"></i>
                  </div>
                </div>
              </div>

              <h2 className="fw-bold text-danger mb-3">Payment Cancelled</h2>
              <p className="text-gray-700 mb-6">
                Your checkout was cancelled before completion. No charges were
                made. You can resume the process anytime or pick a different
                plan.
              </p>

              <div className="d-flex justify-content-center gap-3 flex-wrap mb-8">
                <button
                  className="btn btn-danger px-6"
                  onClick={handleGoToPlans}
                >
                  <i className="fas fa-redo me-2"></i>
                  Try Checkout Again
                </button>
              </div>

              <div className="d-flex justify-content-center">
                <img
                  src={sadImageSrc}
                  alt="Payment cancelled"
                  className="img-fluid"
                  style={{ maxWidth: 220, opacity: 0.9 }}
                  onError={(e) => {
                    e.currentTarget.style.display = "none";
                  }}
                />
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CancelPayment;
