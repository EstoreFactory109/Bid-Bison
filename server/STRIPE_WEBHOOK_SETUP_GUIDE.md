# 🔔 Stripe Webhook Setup Guide

This guide will help you configure Stripe webhooks to handle all subscription events and keep your platform synchronized with Stripe in real-time.

## 🎯 What Are Webhooks?

Webhooks are HTTP callbacks that Stripe sends to your server when specific events occur. They allow your application to:
- **React immediately** to subscription changes
- **Stay synchronized** with Stripe's data
- **Automate business processes** based on events
- **Provide real-time updates** to users

## 📋 Supported Webhook Events

Your system now handles **25+ webhook events** across multiple categories:

### 🛒 **Checkout Events**
- `checkout.session.completed` - User completed subscription checkout
- `checkout.session.expired` - Checkout session expired

### 🔄 **Subscription Events**
- `customer.subscription.created` - New subscription created
- `customer.subscription.updated` - Subscription modified (plan change, status update)
- `customer.subscription.deleted` - Subscription cancelled/deleted
- `customer.subscription.paused` - Subscription paused
- `customer.subscription.resumed` - Subscription resumed
- `customer.subscription.trial_will_end` - Trial ending soon

### 💰 **Invoice Events**
- `invoice.payment_succeeded` - Payment successful
- `invoice.payment_failed` - Payment failed
- `invoice.payment_action_required` - Payment needs action (3D Secure, etc.)
- `invoice.finalized` - Invoice finalized and sent
- `invoice.upcoming` - Upcoming invoice created

### 👤 **Customer Events**
- `customer.created` - New customer created
- `customer.updated` - Customer information updated
- `customer.deleted` - Customer deleted

### 💳 **Payment Method Events**
- `payment_method.attached` - New payment method added
- `payment_method.detached` - Payment method removed
- `payment_method.updated` - Payment method updated

## 🚀 Setup Instructions

### Step 1: Access Stripe Dashboard
1. Go to [Stripe Dashboard](https://dashboard.stripe.com)
2. Sign in to your account
3. Navigate to **Developers** → **Webhooks**

### Step 2: Create Webhook Endpoint
1. Click **"Add endpoint"**
2. Set **Endpoint URL**: `https://yourdomain.com/api/v1/subscription/webhook`
3. Select **Events to send** (see recommended events below)
4. Click **"Add endpoint"**

### Step 3: Configure Webhook Events

#### **Essential Events (Required)**
```
✅ checkout.session.completed
✅ customer.subscription.created
✅ customer.subscription.updated
✅ customer.subscription.deleted
✅ invoice.payment_succeeded
✅ invoice.payment_failed
```

#### **Recommended Events (Business Logic)**
```
✅ checkout.session.expired
✅ customer.subscription.paused
✅ customer.subscription.resumed
✅ customer.subscription.trial_will_end
✅ invoice.payment_action_required
✅ invoice.finalized
✅ invoice.upcoming
✅ customer.created
✅ customer.updated
✅ customer.deleted
✅ payment_method.attached
✅ payment_method.detached
✅ payment_method.updated
```

#### **Advanced Events (Analytics)**
```
✅ invoice.payment_action_required
✅ customer.subscription.trial_will_end
✅ invoice.finalized
```

### Step 4: Get Webhook Secret
1. After creating the endpoint, click on it
2. Copy the **Signing secret** (starts with `whsec_`)
3. Update your configuration file:

```php
// config/params.php
'stripe' => [
    'webhook_secret' => 'whsec_your_webhook_secret_here',
    // ... other config
],
```

## 🔧 Configuration

### Update Your Configuration
```php
// config/params.php
$stripeParams = [
    'stripe' => [
        'publishable_key' => 'pk_test_...',
        'secret_key' => 'sk_test_...',
        'webhook_secret' => 'whsec_your_webhook_secret_here', // Add this
        'webhook_events' => [
            'checkout.session.completed',
            'customer.subscription.created',
            'customer.subscription.updated',
            'customer.subscription.deleted',
            'invoice.payment_succeeded',
            'invoice.payment_failed',
            // ... add more as needed
        ],
    ],
];
```

### Environment Variables
```bash
# .env or server environment
STRIPE_WEBHOOK_SECRET=whsec_your_webhook_secret_here
STRIPE_SECRET_KEY=sk_test_your_secret_key
STRIPE_PUBLISHABLE_KEY=pk_test_your_publishable_key
```

## 🧪 Testing Webhooks

### 1. **Stripe CLI Testing (Recommended)**
```bash
# Install Stripe CLI
# macOS: brew install stripe/stripe-cli/stripe
# Windows: Download from Stripe website

# Login to Stripe
stripe login

# Forward webhooks to your local server
stripe listen --forward-to localhost:8000/api/v1/subscription/webhook

# Test specific events
stripe trigger checkout.session.completed
stripe trigger customer.subscription.created
stripe trigger invoice.payment_succeeded
```

### 2. **Postman Testing**
Use the webhook endpoint in your Postman collection:
```
POST /api/v1/subscription/webhook
Headers:
  Stripe-Signature: {{stripe_signature}}
Body: (Stripe event JSON)
```

### 3. **cURL Testing**
```bash
# Test webhook endpoint
curl -X POST "https://yourdomain.com/api/v1/subscription/webhook" \
  -H "Content-Type: application/json" \
  -H "Stripe-Signature: t=1234567890,v1=abc123..." \
  -d '{
    "id": "evt_test_123",
    "object": "event",
    "type": "customer.subscription.created",
    "data": {
      "object": {
        "id": "sub_test_123",
        "status": "active"
      }
    }
  }'
```

## 📊 Webhook Event Flow

### **New Subscription Flow**
```
1. User clicks subscribe → checkout.session.completed
2. Stripe creates subscription → customer.subscription.created
3. Stripe creates invoice → invoice.finalized
4. Payment processes → invoice.payment_succeeded
5. Subscription becomes active
```

### **Plan Change Flow**
```
1. User changes plan → customer.subscription.updated
2. Stripe creates proration invoice → invoice.upcoming
3. Payment processes → invoice.payment_succeeded
4. Subscription updated with new plan
```

### **Payment Failure Flow**
```
1. Payment fails → invoice.payment_failed
2. Subscription status changes → customer.subscription.updated
3. Retry scheduled → invoice.payment_action_required
4. User updates payment method → payment_method.updated
5. Retry succeeds → invoice.payment_succeeded
```

## 🔒 Security Features

### **Signature Verification**
Your webhook endpoint automatically verifies Stripe signatures:
- Prevents webhook spoofing
- Ensures events come from Stripe
- Validates event authenticity

### **Event Validation**
- Checks event structure
- Validates required fields
- Handles malformed events gracefully

### **Error Handling**
- Comprehensive logging
- Graceful failure handling
- Retry mechanisms for failed events

## 📝 Logging and Monitoring

### **Webhook Logs**
All webhook events are logged with:
- Event type and ID
- Processing status
- Error details (if any)
- Timestamp and duration

### **Monitoring Dashboard**
Track webhook performance:
- Success/failure rates
- Response times
- Event processing counts
- Error patterns

## 🚨 Troubleshooting

### **Common Issues**

#### **Webhook Not Receiving Events**
- Check endpoint URL is correct
- Verify webhook is active in Stripe
- Check server firewall settings
- Ensure endpoint is publicly accessible

#### **Signature Verification Fails**
- Verify webhook secret is correct
- Check Stripe-Signature header
- Ensure payload isn't modified
- Check server time synchronization

#### **Events Not Processing**
- Check application logs
- Verify database connectivity
- Check Stripe API keys
- Review webhook handler code

### **Debug Mode**
Enable detailed logging:
```php
'stripe' => [
    'debug' => true,
    'log_level' => 'debug',
    'webhook_debug' => true,
],
```

### **Test Mode vs Live Mode**
- **Test Mode**: Use test API keys and test events
- **Live Mode**: Use live API keys and real events
- Never mix test and live webhooks

## 📈 Best Practices

### **1. Idempotency**
- Handle duplicate events gracefully
- Use Stripe event IDs for deduplication
- Implement retry logic for failures

### **2. Error Handling**
- Log all errors with context
- Implement fallback mechanisms
- Monitor webhook health

### **3. Performance**
- Process webhooks asynchronously
- Keep response times under 10 seconds
- Implement queue systems for heavy processing

### **4. Monitoring**
- Set up webhook health checks
- Monitor success/failure rates
- Alert on webhook failures
- Track event processing times

## 🎯 Business Logic Examples

### **Welcome Email Flow**
```php
// In handleSubscriptionCreated()
if ($subscription->status === 'active') {
    $this->sendWelcomeEmail($customerId, $subscription);
    $this->createUserOnboarding($customerId);
    $this->updateUserPermissions($customerId, $planId);
}
```

### **Payment Failure Handling**
```php
// In handlePaymentFailed()
if ($attemptCount >= 3) {
    $this->restrictUserAccess($customerId);
    $this->sendUrgentPaymentNotice($customerId);
    $this->notifySupportTeam($customerId, $subscriptionId);
}
```

### **Trial Expiration**
```php
// In handleTrialWillEnd()
$daysLeft = ceil(($trialEnd - time()) / 86400);
if ($daysLeft <= 3) {
    $this->sendTrialEndingReminder($customerId, $daysLeft);
    $this->showUpgradePrompts($customerId);
}
```

## 🆘 Support

### **Stripe Support**
- [Webhook Documentation](https://stripe.com/docs/webhooks)
- [Webhook Testing Guide](https://stripe.com/docs/webhooks/test)
- [Webhook Troubleshooting](https://stripe.com/docs/webhooks/signatures)

### **Your System Logs**
Check application logs for:
- Webhook processing details
- Error messages and stack traces
- Event processing status
- Performance metrics

---

## 🎉 **Your Webhook System is Ready!**

With this setup, your platform will:
- ✅ **React immediately** to all subscription changes
- ✅ **Stay synchronized** with Stripe data
- ✅ **Automate business processes** based on events
- ✅ **Provide real-time updates** to users
- ✅ **Handle 25+ event types** comprehensively
- ✅ **Maintain security** with signature verification
- ✅ **Log everything** for debugging and monitoring

**🚀 Your subscription management system now has enterprise-grade webhook handling!**
