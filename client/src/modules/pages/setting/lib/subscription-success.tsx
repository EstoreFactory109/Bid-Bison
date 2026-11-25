import React, { useEffect, useState, useContext } from "react";
import { useNavigate } from "react-router-dom";
import { GlobalContext } from "../../../../commonContext";
import { MakeApiCall } from "../../../../apis/make-api-call";
import { safeJsonParse } from "../../../../config";
import { trackCheckout } from "../../../../core/tracking/track";
import { clearPendingOffer } from "../../../../core/auth/planSelection";

const SubscriptionSuccess = () => {
  const navigate = useNavigate();
  const contextValue = useContext(GlobalContext);
  const [countdown, setCountdown] = useState(5);
  const [showConfetti, setShowConfetti] = useState(false);

  // Nothing is shown until Stripe's own record says this user really did complete this
  // checkout. The route is otherwise public to anyone signed in, so without this the
  // "Payment Successful" screen — and the conversion pixel on it — could be produced by
  // typing the URL. A pixel that fires on a typed address does not measure conversions.
  //
  // `null` = still checking, `false` = not a real return from Checkout (redirect away),
  // `true` = confirmed.
  const [verified, setVerified] = useState<boolean | null>(null);

  useEffect(() => {
    let cancelled = false;
    const sessionId = new URLSearchParams(window.location.search).get("session_id");

    // No session id at all: nobody came through Checkout. Leave without a flicker of
    // success, and without an error — an old bookmark is not a mistake worth reporting.
    if (!sessionId) {
      navigate("/subscription-plan", { replace: true });
      return;
    }

    (MakeApiCall(
      `subscription/checkout-success?session_id=${encodeURIComponent(sessionId)}`,
      "get", null, true,
    ) as Promise<any>)
      .then((res) => {
        if (cancelled) return;
        const ok = Boolean(res?.status && res?.data?.data?.verified);
        setVerified(ok);
        if (!ok) { navigate("/subscription-plan", { replace: true }); return; }
        // A link offer has done its job once a checkout is confirmed.
        clearPendingOffer();

        // GA4 / Google Ads / Meta purchase. Has its own once-only key, and only fires
        // when the backend counts this checkout (not an active subscriber's card swap).
        trackCheckout(sessionId, res?.data?.data);

        // Confirmed conversion. Reported at most once per checkout session: Stripe
        // stamps session_id onto the redirect, so a refresh, a Back navigation and
        // React's double-mount in development all carry the same one, and none of them
        // is a second conversion.
        const key = `oaiq_trial_started:${sessionId}`;
        try {
          if (localStorage.getItem(key)) return;
          localStorage.setItem(key, String(Date.now()));
        } catch {
          // Storage unavailable (private window): report it rather than lose the
          // conversion, and accept a possible double-count in that rare case.
        }
        (window as any).oaiq?.("measure", "trial_started", { type: "plan_enrollment" });
      })
      .catch(() => {
        // Verification itself failed — the network, not the user. Showing success we
        // cannot stand behind is worse than sending them to the billing page.
        if (!cancelled) { setVerified(false); navigate("/subscription-plan", { replace: true }); }
      });

    return () => { cancelled = true; };
  }, [navigate]);

  // This page is the Stripe Checkout landing, so the session's cached
  // stripe_status is by definition stale here — the user paid seconds ago and
  // localStorage still says otherwise. Refresh it rather than gating on it:
  // GET /subscription/details reconciles against Stripe directly when the
  // webhook hasn't landed yet, and returns a fresh sanitized user_data. Without
  // this the account stays locked until the next sign-in.
  useEffect(() => {
    let cancelled = false;

    (MakeApiCall("subscription/details", "get", null, true) as Promise<any>)
      .then((res) => {
        if (cancelled || !res?.status) return;
        const fresh = res?.data?.user_data;
        if (!fresh) return;

        const stored = safeJsonParse(localStorage.getItem("user_data"), {});
        // /subscription/* returns toPublic(user), which carries neither of
        // these — preserve them or the agency lockout silently clears.
        const merged = {
          ...stored,
          ...fresh,
          login_source: stored?.login_source,
          agency_state: stored?.agency_state,
        };
        localStorage.setItem("user_data", JSON.stringify(merged));
        contextValue?.updateCommonGlobalVal({ user_data: JSON.stringify(merged) });
      })
      .catch(() => {
        /* the celebration still runs; the status refreshes on next load */
      });

    return () => {
      cancelled = true;
    };
  }, []);

  // Countdown starts only once the session is confirmed — otherwise an unverified
  // visitor would watch a redirect timer on a page they are about to be sent away from.
  useEffect(() => {
    if (verified !== true) return;
    setShowConfetti(true);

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
  }, [navigate, verified]);

  const handleGoToPlans = () => navigate("/subscription-plan", { replace: true });

  // Render nothing until Stripe has confirmed the session. A brief blank beats a flash
  // of "Payment Successful!" for someone who never paid.
  if (verified !== true) return null;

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
