<?php
/**
 * Subscription Welcome Email Template
 * 
 * Variables available:
 * - $user_name: User's display name
 * - $plan_name: Name of the subscription plan
 * - $subscription_id: Stripe subscription ID
 * - $status: Subscription status
 * - $current_period_start: Start date of current period
 * - $current_period_end: End date of current period
 * - $amount: Subscription amount
 * - $currency: Currency code
 * - $billing_interval: Billing interval (month/year)
 */
?>

<div class="greeting">
    Hello <?= htmlspecialchars($user_name) ?>! 👋
</div>

<div class="message">
    Welcome to ESF PPC Tool! We're excited to have you on board with our <?= htmlspecialchars($plan_name) ?> plan. 
    Your subscription is now active and you have full access to all the features included in your plan.
</div>

<div class="details">
    <h3>Subscription Details</h3>
    <div class="detail-row">
        <span class="detail-label">Plan:</span>
        <span class="detail-value"><?= htmlspecialchars($plan_name) ?></span>
    </div>
    <div class="detail-row">
        <span class="detail-label">Status:</span>
        <span class="detail-value"><?= htmlspecialchars(ucfirst($status)) ?></span>
    </div>
    <div class="detail-row">
        <span class="detail-label">Subscription ID:</span>
        <span class="detail-value"><?= htmlspecialchars($subscription_id) ?></span>
    </div>
    <div class="detail-row">
        <span class="detail-label">Billing Period:</span>
        <span class="detail-value">
            <?= date('M j, Y', $current_period_start) ?> - <?= date('M j, Y', $current_period_end) ?>
        </span>
    </div>
    <div class="detail-row">
        <span class="detail-label">Amount:</span>
        <span class="detail-value"><?= htmlspecialchars($currency) ?> <?= number_format($amount, 2) ?> / <?= htmlspecialchars($billing_interval) ?></span>
    </div>
</div>

<div class="highlight">
    <strong>Next Steps:</strong>
    <ul style="margin: 10px 0; padding-left: 20px;">
        <li>Complete your profile setup</li>
        <li>Explore your dashboard</li>
        <li>Check out our getting started guide</li>
        <li>Connect your first advertising account</li>
    </ul>
</div>

<div style="text-align: center;">
    <a href="<?= Yii::$app->request->hostInfo ?>/dashboard" class="cta-button">
        Go to Dashboard
    </a>
</div>

<div class="divider"></div>

<div class="message">
    <strong>Need Help?</strong><br>
    Our support team is here to help you get the most out of your subscription. 
    Don't hesitate to reach out if you have any questions or need assistance.
</div>

<div style="text-align: center;">
    <a href="<?= Yii::$app->request->hostInfo ?>/support" class="cta-button" style="background: #6c757d;">
        Contact Support
    </a>
</div>
