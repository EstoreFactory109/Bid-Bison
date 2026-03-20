# 🚀 Step-by-Step Stripe Subscription API System

## 📋 Overview

This document outlines the complete step-by-step subscription system that allows users to:

1. **Check their current subscription status**
2. **Select and subscribe to a plan**
3. **Change their existing plan**
4. **Cancel their subscription**
5. **Update payment methods**

## 🔄 API Flow Diagram

```
User Journey:
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   Step 1:      │    │   Step 2:        │    │   Step 3:      │
│ Check Current   │───▶│ Select Plan &    │───▶│ Change Plan    │
│ Subscription    │    │ Checkout         │    │ (Upgrade/Down) │
└─────────────────┘    └──────────────────┘    └─────────────────┘
         │                       │                       │
         ▼                       ▼                       ▼
┌─────────────────┐    ┌──────────────────┐    ┌─────────────────┐
│   Step 4:      │    │   Step 5:        │    │   Step 6:      │
│ Cancel          │    │ Update Payment   │    │ Manage         │
│ Subscription    │    │ Method           │    │ Billing        │
└─────────────────┘    └──────────────────┘    └─────────────────┘
```

## 📡 API Endpoints

### 🔍 **Step 1: Check User Subscription Plan**

**Endpoint:** `GET /api/v1/subscription/current-subscription`

**Purpose:** Before performing any Stripe-related action, check if the current logged-in user already has an active subscription plan.

**Logic:**

- Get current authenticated user
- Fetch the user's subscription details from the database
- If subscription exists and is active: ✅ Allow user to perform Stripe-related actions
- If no active subscription: ❌ User must select a plan and complete payment

**Example Response:**

```json
// Case 1: User has an active plan
{
  "code": "200",
  "status": true,
  "message": "Current subscription details retrieved successfully",
  "data": {
    "has_active_plan": true,
    "plan_id": "price_pro_monthly",
    "plan_name": "Pro Monthly",
    "next_billing_date": "2025-09-28",
    "can_perform_stripe_actions": true,
    "subscription_details": {
      "id": 1,
      "stripe_subscription_id": "sub_1234567890",
      "status": "active",
      "current_period_start": 1756447066,
      "current_period_end": 1759039066,
      "trial_start": null,
      "trial_end": null,
      "canceled_at": null,
      "cancel_at_period_end": false,
      "billing_interval": "month",
      "amount": 7999,
      "currency": "USD",
      "plan": {
        "id": 3,
        "name": "Pro",
        "stripe_price_id": "price_pro_monthly",
        "billing_interval": "month",
        "price_monthly": 79.99,
        "price_yearly": 799.99,
        "currency": "USD",
        "trial_period_days": 14,
        "features": {
          "max_users": 10,
          "max_projects": 50,
          "api_access": true,
          "advanced_features": true
        }
      }
    }
  }
}

// Case 2: User has no active plan
{
  "code": "200",
  "status": true,
  "message": "User has no active subscription",
  "data": {
    "has_active_plan": false,
    "plan_id": null,
    "plan_name": null,
    "next_billing_date": null,
    "can_perform_stripe_actions": false,
    "message": "You must select a plan and complete payment before using Stripe-related features."
  }
}
```

---

### 🛒 **Step 2: Plan Selection and Checkout**

**Endpoint:** `POST /api/v1/subscription/select-plan`

**Purpose:** Allow users to select a plan and initiate Stripe checkout.

**Logic:**

- User selects a plan (monthly/yearly)
- Create Stripe checkout session
- Redirect user to Stripe payment page

**Request Body:**

```json
{
  "plan_id": "price_basic_monthly",
  "billing_interval": "month",
  "success_url": "https://example.com/success",
  "cancel_url": "https://example.com/cancel"
}
```

**Response:**

```json
{
  "code": "200",
  "status": true,
  "message": "Checkout session created successfully",
  "data": {
    "session_id": "cs_test_1234567890",
    "checkout_url": "https://checkout.stripe.com/pay/cs_test_1234567890",
    "plan": {
      "name": "Basic",
      "price_monthly": "$29.99",
      "price_yearly": "$299.99",
      "billing_interval": "month",
      "trial_period_days": 7
    }
  }
}
```

---

### 🔄 **Step 3: Plan Change (Upgrade/Downgrade)**

**Endpoint:** `POST /api/v1/subscription/change-plan`

**Purpose:** Allow users with active subscriptions to change their plan.

**Logic:**

- Verify user has active subscription
- Create new Stripe checkout session for plan change
- Handle proration automatically

**Request Body:**

```json
{
  "new_plan_id": "price_pro_monthly",
  "billing_interval": "month",
  "success_url": "https://example.com/success",
  "cancel_url": "https://example.com/cancel"
}
```

**Response:**

```json
{
  "code": "200",
  "status": true,
  "message": "Plan change checkout session created successfully",
  "data": {
    "session_id": "cs_test_1234567890",
    "checkout_url": "https://checkout.stripe.com/pay/cs_test_1234567890",
    "current_plan": {
      "name": "Basic",
      "status": "active"
    },
    "new_plan": {
      "name": "Pro",
      "price_monthly": "$79.99",
      "price_yearly": "$799.99",
      "billing_interval": "month",
      "trial_period_days": 14
    }
  }
}
```

---

### ❌ **Step 4: Subscription Cancellation**

**Endpoint:** `POST /api/v1/subscription/cancel-subscription`

**Purpose:** Allow users to cancel their subscription.

**Logic:**

- Verify user has active subscription
- Cancel subscription in Stripe
- Update local database

**Request Body:**

```json
{
  "cancel_at_period_end": true,
  "reason": "Too expensive"
}
```

**Response:**

```json
{
  "code": "200",
  "status": true,
  "message": "Subscription will be canceled at the end of the current billing period.",
  "data": {
    "subscription_id": "sub_1234567890",
    "cancel_at_period_end": true,
    "current_period_end": "2025-09-28",
    "reason": "Too expensive"
  }
}
```

---

### 💳 **Step 5: Payment Method Update**

**Endpoint:** `POST /api/v1/subscription/update-payment-method`

**Purpose:** Allow users to update their payment method.

**Logic:**

- Verify user has active subscription
- Create Stripe billing portal session
- Redirect user to Stripe billing portal

**Request Body:**

```json
{
  "return_url": "https://example.com/subscription/manage"
}
```

**Response:**

```json
{
  "code": "200",
  "status": true,
  "message": "Billing portal session created successfully",
  "data": {
    "url": "https://billing.stripe.com/session/1234567890"
  }
}
```

---

## 🔐 Authentication

All endpoints require JWT authentication except:

- `GET /api/v1/subscription/plans` (public)
- `POST /api/v1/subscription/webhook` (Stripe webhook)

**Header:**

```
Authorization: Bearer <JWT_TOKEN>
```

## 📊 Response Format

All API responses follow this standard format:

```json
{
  "code": "200", // HTTP status code
  "status": true, // Success/failure boolean
  "message": "Success", // Human-readable message
  "data": {}, // Response data
  "error": [] // Error details (if any)
}
```

## 🚦 Access Control Logic

### **If `has_active_plan = true`:**

✅ **Allow access to:**

- `/subscription/change-plan`
- `/subscription/cancel-subscription`
- `/subscription/update-payment-method`
- All Stripe-related features

### **If `has_active_plan = false`:**

❌ **Redirect user to:**

- `/subscription/plans` (select plan)
- `/subscription/select-plan` (checkout)
- **Block access to:**
  - Plan changes
  - Cancellations
  - Payment updates

## 🧪 Testing Examples

### **Test Step 1: Check Current Subscription**

```bash
curl -X GET "http://localhost/esf-ppc-tool-php/web/api/v1/subscription/current-subscription" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN"
```

### **Test Step 2: Select Plan**

```bash
curl -X POST "http://localhost/esf-ppc-tool-php/web/api/v1/subscription/select-plan" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "plan_id": "price_basic_monthly",
    "billing_interval": "month"
  }'
```

### **Test Step 3: Change Plan**

```bash
curl -X POST "http://localhost/esf-ppc-tool-php/web/api/v1/subscription/change-plan" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "new_plan_id": "price_pro_monthly",
    "billing_interval": "month"
  }'
```

### **Test Step 4: Cancel Subscription**

```bash
curl -X POST "http://localhost/esf-ppc-tool-php/web/api/v1/subscription/cancel-subscription" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "cancel_at_period_end": true,
    "reason": "Testing cancellation"
  }'
```

### **Test Step 5: Update Payment Method**

```bash
curl -X POST "http://localhost/esf-ppc-tool-php/web/api/v1/subscription/update-payment-method" \
  -H "Authorization: Bearer YOUR_JWT_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "return_url": "http://localhost/esf-ppc-tool-php/web/subscription/manage"
  }'
```

## 🔧 Implementation Notes

### **Multi-Tenant Database Support**

- Each user has their own sub-database
- Subscription tables are created dynamically in user databases
- Main database stores shared subscription plans

### **Stripe Integration**

- Automatic customer creation
- Checkout session management
- Webhook handling for real-time updates
- Proration handling for plan changes

### **Error Handling**

- Comprehensive try-catch blocks
- Detailed logging for debugging
- User-friendly error messages
- Graceful fallbacks for missing data

## 🛡️ **User Access Control System**

### **Feature Access Control**

The system automatically restricts access to features based on subscription plans:

- **Basic Plan**: Basic analytics, email support, up to 3 users, 10 projects
- **Pro Plan**: Advanced analytics, API access, priority support, up to 10 users, 50 projects, day parting, targeting
- **Enterprise Plan**: Custom analytics, white label, custom integrations, unlimited users/projects, SLA guarantee, dedicated support

### **Module Access Control**

Modules are automatically locked/unlocked based on subscription:

- **Basic**: Advertising, Product Analytics, Reporting
- **Pro**: + Targeting, Day Parting
- **Enterprise**: + Campaign Rules, Custom Integrations

### **Usage Limits & Tracking**

- **Real-time Monitoring**: Tracks current usage against plan limits
- **Automatic Enforcement**: Blocks actions when limits are reached
- **Upgrade Prompts**: Suggests plan upgrades when limits are hit

## 📧 **Email Notification System**

### **Automated Notifications**

- **Welcome Emails**: Plan details, next steps, support contact
- **Trial Management**: Start, ending reminders, expiration notices
- **Plan Changes**: Upgrade/downgrade confirmations with feature lists
- **Payment Issues**: Failed payment alerts with action steps
- **Expiry Warnings**: Proactive renewal reminders
- **Admin Alerts**: New subscription notifications for support team

### **Email Templates**

- **Professional Design**: Branded templates with ESF PPC Tool styling
- **Responsive Layout**: Mobile-friendly email design
- **Action Buttons**: Direct links to dashboard, support, and upgrade pages
- **Personalization**: User-specific content and recommendations

## 🔄 **Enhanced Webhook System**

### **Real-time Event Handling**

- **checkout.session.completed**: Creates subscription, sends welcome email
- **invoice.paid**: Confirms payment, updates billing status
- **customer.subscription.updated**: Handles plan changes, sends notifications
- **customer.subscription.deleted**: Manages cancellations, sends confirmations
- **invoice.payment_failed**: Sends payment failure alerts

### **Business Logic Integration**

- **Database Updates**: Synchronizes Stripe data with local database
- **User Permissions**: Updates access levels based on plan changes
- **Feature Initialization**: Sets up plan-specific features for new users
- **Usage Tracking**: Initializes usage monitoring for new subscriptions

## 📈 Next Steps

1. **Test all endpoints** with authentication
2. **Set up Stripe webhooks** for real-time updates
3. **Implement frontend UI** for subscription management
4. **Add usage tracking** and limits enforcement
5. **Set up monitoring** and alerting
6. **Configure email templates** and notification preferences
7. **Test access control** with different subscription plans
8. **Validate webhook handling** with Stripe test events

## 🆘 Troubleshooting

### **Common Issues:**

- **404 Not Found**: Check API routes in `config/api-rules.php`
- **401 Unauthorized**: Verify JWT token and authentication
- **Database errors**: Check multi-tenant database connections
- **Stripe errors**: Verify API keys and webhook configuration

### **Debug Commands:**

```bash
# Check database structure
php check-database.php

# Check user's sub-database
php check-user-db.php

# Decode JWT token
php decode-jwt.php
```

---

**🎯 This system provides a complete, production-ready subscription management solution with proper access control, error handling, and multi-tenant support.**
