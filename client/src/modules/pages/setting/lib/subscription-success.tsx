import React, { useEffect, useState, useContext } from "react";
import { useNavigate } from "react-router-dom";
import { GlobalContext } from "../../../../commonContext";

const SubscriptionSuccess = () => {
  const navigate = useNavigate();
  const contextValue = useContext(GlobalContext);
  const [countdown, setCountdown] = useState(5);
  const [showConfetti, setShowConfetti] = useState(false);
  const [allowApi, setAllowApi] = useState(false);

  useEffect(() => {
    // Determine if API calls are allowed based on user_data.stripe_status
    try {
      const userDataRaw = localStorage.getItem("user_data");
      const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
      const stripeStatus = userData?.stripe_status;
      const isAllowed =
        stripeStatus === "trialing" ||
        stripeStatus === "active" ||
        stripeStatus === "canceling";
      setAllowApi(isAllowed);

      console.log("Stripe Status:", stripeStatus);
      console.log("API Calls Allowed:", isAllowed);

      if (!isAllowed) {
        console.log(
          "User does not have active subscription. API calls disabled."
        );
        // Do not call any API on this page
        return;
      }
    } catch (error) {
      console.error("Error checking subscription status:", error);
      setAllowApi(false);
      return;
    }

    // Start confetti animation
    setShowConfetti(true);

    // Countdown timer
    const timer = setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          navigate("/subscription-plan", { replace: true });
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [navigate]);

  // Helper function to check if API calls are allowed
  const checkSubscriptionStatus = () => {
    try {
      const userDataRaw = localStorage.getItem("user_data");
      const userData = userDataRaw ? JSON.parse(userDataRaw) : null;
      const stripeStatus = userData?.stripe_status;
      return (
        stripeStatus === "trialing" ||
        stripeStatus === "active" ||
        stripeStatus === "canceling"
      );
    } catch (error) {
      console.error("Error checking subscription status:", error);
      return false;
    }
  };

  const handleGoToPlans = () => {
    // Check subscription status before navigation
    const hasActiveSubscription = checkSubscriptionStatus();
    console.log(
      "Navigating to plans. Active subscription:",
      hasActiveSubscription
    );

    if (hasActiveSubscription) {
      // Only allow navigation if user has active subscription
      navigate("/subscription-plan", { replace: true });
    } else {
      console.log(
        "User does not have active subscription. Navigation blocked."
      );
      // You can show a notification or redirect to subscription page
      navigate("/subscription-plan", { replace: true });
    }
  };

  return (
    <div id="kt_content_container" className="container-fluid">
      <style>{`
        @keyframes successPulse {
          0% { transform: scale(0.8); opacity: 0; }
          50% { transform: scale(1.1); opacity: 1; }
          100% { transform: scale(1); opacity: 1; }
        }
        
        @keyframes confetti {
          0% { transform: translateY(-100vh) rotate(0deg); opacity: 1; }
          100% { transform: translateY(100vh) rotate(720deg); opacity: 0; }
        }
        
        @keyframes bounceIn {
          0% { transform: scale(0.3); opacity: 0; }
          50% { transform: scale(1.05); }
          70% { transform: scale(0.9); }
          100% { transform: scale(1); opacity: 1; }
        }
        
        @keyframes slideInUp {
          0% { transform: translateY(50px); opacity: 0; }
          100% { transform: translateY(0); opacity: 1; }
        }
        
        @keyframes fadeIn {
          0% { opacity: 0; }
          100% { opacity: 1; }
        }
        
        @keyframes countdownPulse {
          0% { transform: scale(1); }
          50% { transform: scale(1.1); }
          100% { transform: scale(1); }
        }
        
        .success-card {
          background: linear-gradient(135deg, #28a745 0%, #20c997 100%);
          border: none;
          box-shadow: 0 20px 60px rgba(40, 167, 69, 0.3);
          animation: bounceIn 0.8s ease-out;
        }
        
        .success-icon {
          animation: successPulse 1.2s ease-out;
        }
        
        .success-title {
          animation: slideInUp 0.8s ease-out 0.3s both;
        }
        
        .success-message {
          animation: slideInUp 0.8s ease-out 0.5s both;
        }
        
        .success-buttons {
          animation: slideInUp 0.8s ease-out 0.7s both;
        }
        
        .countdown-circle {
          animation: countdownPulse 1s ease-in-out infinite;
        }
        
        .confetti {
          position: fixed;
          width: 10px;
          height: 10px;
          background: #ffd700;
          animation: confetti 3s linear infinite;
        }
        
        .confetti:nth-child(2n) {
          background: #ff6b6b;
          animation-delay: 0.5s;
        }
        
        .confetti:nth-child(3n) {
          background: #4ecdc4;
          animation-delay: 1s;
        }
        
        .confetti:nth-child(4n) {
          background: #45b7d1;
          animation-delay: 1.5s;
        }
        
        .confetti:nth-child(5n) {
          background: #96ceb4;
          animation-delay: 2s;
        }
        
        .btn-success-glow {
          background: linear-gradient(45deg, #28a745, #20c997);
          border: none;
          box-shadow: 0 4px 15px rgba(40, 167, 69, 0.3);
          transition: all 0.3s ease;
        }
        
        .btn-success-glow:hover {
          transform: translateY(-2px);
          box-shadow: 0 8px 25px rgba(40, 167, 69, 0.4);
        }
        
        .btn-ghost {
          background: linear-gradient(45deg, #ffffff, #f8f9fa);
          border: 1px solid #e9ecef;
          transition: all 0.3s ease;
        }
        
        .btn-ghost:hover {
          transform: translateY(-2px);
          box-shadow: 0 8px 25px rgba(0,0,0,0.1);
        }
        
        .checkmark-circle {
          width: 80px;
          height: 80px;
          border-radius: 50%;
          background: rgba(255, 255, 255, 0.2);
          display: flex;
          align-items: center;
          justify-content: center;
          margin: 0 auto 2rem;
        }
        
        .checkmark {
          width: 40px;
          height: 40px;
          border-radius: 50%;
          background: white;
          display: flex;
          align-items: center;
          justify-content: center;
          animation: successPulse 1.5s ease-out;
        }
      `}</style>

      {/* Confetti Animation */}
      {showConfetti && (
        <>
          {[...Array(20)].map((_, i) => (
            <div
              key={i}
              className="confetti"
              style={{
                left: `${Math.random() * 100}%`,
                animationDelay: `${Math.random() * 3}s`,
                animationDuration: `${2 + Math.random() * 2}s`,
              }}
            />
          ))}
        </>
      )}

      <div className="row justify-content-center mt-10">
        <div className="col-xl-7 col-lg-8 col-md-10">
          <div className="card success-card text-white">
            <div className="card-body p-10 text-center">
              {/* Success Icon */}
              <div className="success-icon">
                <div className="checkmark-circle">
                  <div className="checkmark">
                    <i className="fas fa-check text-success fs-2"></i>
                  </div>
                </div>
              </div>

              {/* Success Title */}
              <h2 className="success-title fw-bold text-white mb-3 fs-1">
                Payment Successful! 🎉
              </h2>

              {/* Success Message */}
              <p className="success-message text-white text-opacity-90 mb-6 fs-5">
                Your subscription has been activated successfully. Welcome to
                our premium features! You'll be redirected to your subscription
                details in <span className="fw-bold">{countdown}</span> seconds.
              </p>

              {/* Countdown Circle */}
              <div className="countdown-circle d-inline-flex align-items-center justify-content-center mb-6">
                <div
                  className="bg-white bg-opacity-20 rounded-circle d-flex align-items-center justify-content-center"
                  style={{ width: "60px", height: "60px" }}
                >
                  <span className="text-white fw-bold fs-3">{countdown}</span>
                </div>
              </div>

              {/* Action Buttons */}
              <div className="success-buttons d-flex justify-content-center gap-3 flex-wrap">
                <button
                  className="btn btn-success-glow px-6 py-3 fw-bold"
                  onClick={handleGoToPlans}
                >
                  <i className="fas fa-cog me-2"></i>
                  View Subscription
                </button>
              </div>

              {/* Success Features */}
              <div className="mt-8 pt-6 border-top border-white border-opacity-20">
                <div className="row g-4">
                  <div className="col-md-4">
                    <div className="text-center">
                      <div
                        className="bg-white bg-opacity-20 rounded-circle d-inline-flex align-items-center justify-content-center mb-3"
                        style={{ width: "50px", height: "50px" }}
                      >
                        <i className="fas fa-rocket text-white"></i>
                      </div>
                      <h6 className="text-white mb-1">Instant Access</h6>
                      <small className="text-white text-opacity-75">
                        All features unlocked
                      </small>
                    </div>
                  </div>
                  <div className="col-md-4">
                    <div className="text-center">
                      <div
                        className="bg-white bg-opacity-20 rounded-circle d-inline-flex align-items-center justify-content-center mb-3"
                        style={{ width: "50px", height: "50px" }}
                      >
                        <i className="fas fa-shield-alt text-white"></i>
                      </div>
                      <h6 className="text-white mb-1">Secure Payment</h6>
                      <small className="text-white text-opacity-75">
                        SSL encrypted
                      </small>
                    </div>
                  </div>
                  <div className="col-md-4">
                    <div className="text-center">
                      <div
                        className="bg-white bg-opacity-20 rounded-circle d-inline-flex align-items-center justify-content-center mb-3"
                        style={{ width: "50px", height: "50px" }}
                      >
                        <i className="fas fa-headset text-white"></i>
                      </div>
                      <h6 className="text-white mb-1">24/7 Support</h6>
                      <small className="text-white text-opacity-75">
                        Always here to help
                      </small>
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};

export default SubscriptionSuccess;
