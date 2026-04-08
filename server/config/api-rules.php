<?php
return [

    #URL for Auth Management
    'OPTIONS,POST api/v1/login' => 'auth/login',
    'OPTIONS,POST api/v1/user-token' => 'auth/user-token',
    'OPTIONS,POST api/v1/sign-up' => 'auth/sign-up',
    'OPTIONS,POST api/v1/check-verification-code' => 'auth/check-verification-code',
    'OPTIONS,POST api/v1/check-migration-status' => 'auth/check-migration-status',
    'OPTIONS,POST api/v1/forgot-password' => 'auth/forgot-password',
    'OPTIONS,PUT api/v1/reset-password' => 'auth/reset-password',
    'OPTIONS,GET api/v1/countries' => 'auth/get-country',


    # URL for Users Management
    'OPTIONS,GET api/v1/user' => 'user',
    'OPTIONS,POST api/v1/user' => 'user/store',
    'OPTIONS,POST api/v1/user/check-email' => 'user/check-email',
    'OPTIONS,GET api/v1/user/switch-user/<id>' => 'user/switch-user',
    'OPTIONS,POST api/v1/user/<id>' => 'user/update',
    'OPTIONS,DELETE api/v1/user/<id>' => 'user/delete',
    'OPTIONS,PUT api/v1/user/default-marketplace' => 'user/default-marketplace',
    'OPTIONS,GET api/v1/user/get-all-sub-user' => 'user/get-all-sub-user',
    'OPTIONS,GET api/v1/user/switch-sub-user/<id>' => 'user/switch-sub-user',
    'OPTIONS,GET api/v1/user/client-invitation-mail/<id>' => 'user/client-invitation-mail',
    'OPTIONS,GET api/v1/user/get-all-seller' => 'user/get-all-seller',


    # URL for Log Management
    'OPTIONS,GET api/v1/user/central-log-system' => 'system-log/central-log-system',
    'OPTIONS,GET api/v1/user/system-error-log' => 'system-log/user-system-log',
    'OPTIONS,GET api/v1/event-name-list' => 'system-log/event-name-list',

    # URL for Data Scheduler
    'OPTIONS,GET api/v1/user/data-scheduler' => 'system-log/data-scheduler',

    # URL for User Credentials
    'OPTIONS,GET api/v1/user-credentials' => 'user-setting/user-credentials',
    'OPTIONS,POST api/v1/user-credential/generate-refresh-token' => 'user-setting/generate-refresh-token',
    'OPTIONS,POST api/v1/user-credential/update-sp-credential' => 'user-setting/update-sp-credential',
    'OPTIONS,POST api/v1/user-credential/generate-refresh-ad-token' => 'user-setting/generate-ad-refresh-token',
    'OPTIONS,POST api/v1/user-credential/save-ad-profile' => 'user-setting/save-ad-profile',
    'OPTIONS,GET api/v1/marketplaces/get-marketplace-by-credential' => 'marketplace/get-marketplace-by-credential',
    'OPTIONS,GET api/v1/marketplaces/get-marketplace-by-region' => 'marketplace/get-marketplace-by-region',

    # URL for Campaigns
    'OPTIONS,GET api/v1/advertising/get-campaigns' => 'advertising/campaigns/get-created-campaigns',
    'OPTIONS,POST api/v1/advertising/create-campaign' => 'advertising/campaigns/create-campaign',
    'OPTIONS,PUT api/v1/advertising/update-campaign/<id>' => 'advertising/campaigns/update-campaign',
    'OPTIONS,GET api/v1/report/product-list' => 'report/report/product-list',
    'OPTIONS,POST api/v1/advertising/get-bid-suggestions' => 'advertising/campaigns/get-bid-suggestions',
    'OPTIONS,POST api/v1/advertising/get-keyword-targeting-suggestions' => 'advertising/campaigns/get-keyword-targeting-suggestions',
    'OPTIONS,POST api/v1/advertising/get-product-targeting-suggestions' => 'advertising/campaigns/get-product-targeting-suggestions',
    'OPTIONS,POST api/v1/advertising/get-categories-targeting-suggestions' => 'advertising/campaigns/get-categories-targeting-suggestions',
    'OPTIONS,GET api/v1/advertising/all-portfolios' => 'advertising/campaigns/all-portfolios',
    'OPTIONS,PUT api/v1/advertising/update-bulk-campaign' => 'advertising/campaigns/update-bulk-campaign',
    'OPTIONS,POST api/v1/advertising/get-brand-list' => 'advertising/campaigns/get-brand-list',
    'OPTIONS,POST api/v1/advertising/create-stores-assets' => 'advertising/campaigns/create-stores-assets',
    'OPTIONS,POST api/v1/advertising/get-ad-group-list' => 'advertising/campaigns/get-ad-group-list',
    'OPTIONS,POST api/v1/advertising/check-product-by-asin' => 'advertising/campaigns/check-product-by-asin',
    'OPTIONS,POST api/v1/advertising/check-product-by-file' => 'advertising/campaigns/check-product-by-file',
    'OPTIONS,POST api/v1/advertising/get-negative-targeting-brand-suggestions' => 'advertising/campaigns/get-negative-targeting-brand-suggestions',
    'OPTIONS,POST api/v1/advertising/get-negative-targeting-brand-search' => 'advertising/campaigns/get-negative-targeting-brand-search',
    'OPTIONS,GET api/v1/advertising/get-all-campaigns' => 'advertising/campaigns/get-all-campaigns',
    'OPTIONS,POST api/v1/advertising/check-product-targeting-by-asin' => 'advertising/campaigns/check-product-targeting-by-asin',
    'OPTIONS,POST api/v1/advertising/get-targeting-categories-list' => 'advertising/campaigns/get-targeting-categories-list',
    'OPTIONS,PUT api/v1/advertising/update-campaign-filter' => 'advertising/campaigns/update-campaign-filter',
    'OPTIONS,GET api/v1/advertising/campaign-placements' => 'advertising/placement/get-placement-list',

    # URL for Campaign Portfolio
    'OPTIONS,POST api/v1/advertising/get-all-portfolios' => 'advertising/portfolio/get-all-portfolios',
    'OPTIONS,POST api/v1/advertising/create-portfolio' => 'advertising/portfolio/create-portfolio',
    'OPTIONS,PUT api/v1/advertising/update-portfolio' => 'advertising/portfolio/update-portfolio',
    'OPTIONS,GET api/v1/advertising/portfolio-campaigns' => 'advertising/portfolio/portfolio-campaigns',

    # URL for Rule Management
    'OPTIONS,POST api/v1/rule-management/create-rule' => 'advertising/rule-management/create-rule',
    'OPTIONS,GET api/v1/rule-management/get-create-rule-dd-values' => 'advertising/rule-management/get-rule-drop-down-data',
    'OPTIONS,GET api/v1/rule-management/get-rules' => 'advertising/rule-management/rule-list',
    'OPTIONS,PUT api/v1/rule-management/update-rule/<id>' => 'advertising/rule-management/update-rule',
    'OPTIONS,DELETE api/v1/rule-management/master-rule/<id>' => 'advertising/rule-management/delete-master-rule',
    'OPTIONS,GET api/v1/rule-management/get-applied-rule-logs' => 'advertising/rule-management/applied-rule-logs',
    'OPTIONS,POST api/v1/rule-management/budget/get-recommended-events' => 'advertising/rule-management/get-recommended-events',
    'OPTIONS,PUT api/v1/rule-management/update-status-rule/<id>' => 'advertising/rule-management/update-status-rule',
    'OPTIONS,GET api/v1/rule-management/get-rule/<id>' => 'advertising/rule-management/get-rule',
    'OPTIONS,GET api/v1/rule-management/get-action-logs' => 'advertising/rule-management/get-action-logs',
    'OPTIONS,GET api/v1/rule-management/get-target-list' => 'advertising/rule-management/get-target-list',

    # URL for Campaigns Analytics
    'OPTIONS,GET api/v1/campaigns-analytics/all-campaigns-table-data' => 'advertising/campaigns-analytics/all-campaigns-data',
    'OPTIONS,GET api/v1/advertising/get-all-campaigns-list' => 'advertising/campaigns-analytics/get-all-campaigns-list',
    'OPTIONS,GET api/v1/campaigns-analytics/export-campaigns' => 'advertising/campaigns-analytics/campaign-report-export',

    # URL for Advertising Dashboard
    'OPTIONS,GET api/v1/advertising/dashboard/filters' => 'advertising/dashboard/filter-data',
    'OPTIONS,GET api/v1/advertising/dashboard/dashboard-cards-data' => 'advertising/dashboard/dashboard-card-data',
    'OPTIONS,GET api/v1/advertising/dashboard/targeting-card-data' => 'advertising/dashboard/targeting-data',
    'OPTIONS,GET api/v1/advertising/dashboard/active-campaigns' => 'advertising/dashboard/active-campaigns',
    'OPTIONS,GET api/v1/advertising/dashboard/performance-metrics' => 'advertising/dashboard/performance-metrics',
    'OPTIONS,GET api/v1/advertising/dashboard/daily-performance-trend' => 'advertising/dashboard/daily-performance-trend',
    'OPTIONS,GET api/v1/advertising/dashboard/top-search-term' => 'advertising/dashboard/top-search-term',
    'OPTIONS,GET api/v1/advertising/dashboard/active-keywords' => 'advertising/dashboard/active-keywords',

    # URL for Recommendation Alerts
    'OPTIONS,GET api/v1/recommendation-alerts' => 'recommendation-alerts',
    'OPTIONS,GET api/v1/recommendation-alerts/product-list' => 'recommendation-alerts/product-list',
    'OPTIONS,GET api/v1/recommendation-alerts/unread-notification' => 'recommendation-alerts/unread-notification',
    'OPTIONS,PUT api/v1/recommendation-alerts/update-unread-notification' => 'recommendation-alerts/update-unread-notification',

    # URL for Advertisement Report
    'OPTIONS,GET api/v1/advertisement-report-type' => 'advertising/advertising/get-type',

    # URL for Keyword Targeting
    'OPTIONS,POST api/v1/keyword-targeting/get-search-term' => 'advertising/keyword-targeting/get-search-term-list',
    'OPTIONS,POST api/v1/keyword-targeting/create-keywords' => 'advertising/keyword-targeting/create-keywords',
    'OPTIONS,POST api/v1/keyword-targeting/create-negative-keywords' => 'advertising/keyword-targeting/create-negative-keywords',

    # URL for Keywords Management
    'OPTIONS,GET api/v1/keyword/get-keyword-list' => 'advertising/keyword',

    # URL for Day Parting
    'OPTIONS,POST api/v1/day-parting/create-configuration' => 'advertising/day-parting/create-configuration',
    'OPTIONS,PUT api/v1/day-parting/update-configuration/<id>' => 'advertising/day-parting/update-configuration',
    'OPTIONS,GET api/v1/day-parting/get-day-parting-list' => 'advertising/day-parting',
    'OPTIONS,GET api/v1/day-parting/get-day-parting-configuration/<id>' => 'advertising/day-parting/get-configuration',
    'OPTIONS,PUT api/v1/day-parting/update-status/<id>' => 'advertising/day-parting/update-status',
    'OPTIONS,GET api/v1/day-parting/get-keyword-list' => 'advertising/day-parting/get-keyword-list',
    'OPTIONS,GET api/v1/day-parting/action-logs' => 'advertising/day-parting/action-logs',

    # Product Analytics
    'OPTIONS,GET api/v1/product-analytics/get-product-list' => 'productAnalytics/product-detail/get-product',
    'OPTIONS,GET api/v1/product-analytics/product-ads' => 'productAnalytics/product-detail/product-ads',

    # Targeting Report
    'OPTIONS,GET api/v1/targeting/keyword-list' => 'targeting/targeting/get-keyword-list',
    'OPTIONS,GET api/v1/targeting/keyword-search-term' => 'targeting/targeting/get-search-term',
    'OPTIONS,PUT api/v1/targeting/update-keyword-bid' => 'targeting/targeting/update-keyword-bid',
    'OPTIONS,GET api/v1/targeting/product-search-term' => 'targeting/targeting/product-search-term',


    # Ad Group Report
    'OPTIONS,GET api/v1/advertising/ad-group-list' => 'advertising/ad-group/get-ad-group-list',
    'OPTIONS,PUT api/v1/advertising/update-ad-group' => 'advertising/ad-group/update-ad-group',

    #Commanfilter
    'OPTIONS,GET api/v1/filter-data' => 'auth/filter-data',

    # URL for Subscription Management (in logical order)

    # 0. TEST ENDPOINT (No Auth Required)
    'OPTIONS,GET api/v1/subscription/test' => 'subscription/test',
    'OPTIONS,GET api/v1/subscription/test-status-mapping' => 'subscription/test-status-mapping',

    # 1. BROWSE & SELECT PLANS (Public - No Auth Required)
    'OPTIONS,GET api/v1/subscription/plans' => 'subscription/plans',

    # 2. CHECKOUT CALLBACKS (Public - No Auth Required - Called by Stripe)
    'OPTIONS,GET api/v1/subscription/checkout-success' => 'subscription/checkout-success',
    'OPTIONS,GET api/v1/subscription/checkout-cancel' => 'subscription/checkout-cancel',

    # 3. CHECK CURRENT SUBSCRIPTION STATUS (Auth Required)
    'OPTIONS,GET api/v1/subscription/current-subscription' => 'subscription/current-subscription',
    'OPTIONS,GET api/v1/subscription/details' => 'subscription/details',
    'OPTIONS,GET api/v1/subscription/upcoming-invoice' => 'subscription/upcoming-invoice',

    # 4. SUBSCRIBE & CHECKOUT (Auth Required)
    'OPTIONS,POST api/v1/subscription/select-plan' => 'subscription/select-plan',
    'OPTIONS,POST api/v1/subscription/checkout' => 'subscription/checkout',

    # 4. MANAGE EXISTING SUBSCRIPTION (Auth Required)
    'OPTIONS,POST api/v1/subscription/change-plan' => 'subscription/change-plan',
    'OPTIONS,POST api/v1/subscription/update-payment-method' => 'subscription/update-payment-method',
    'OPTIONS,POST api/v1/subscription/billing-portal' => 'subscription/billing-portal',

    # 5. CANCEL & REACTIVATE (Auth Required)
    'OPTIONS,POST api/v1/subscription/cancel-subscription' => 'subscription/cancel-subscription',
    'OPTIONS,POST api/v1/subscription/cancel' => 'subscription/cancel',
    'OPTIONS,POST api/v1/subscription/reactivate' => 'subscription/reactivate',

    # 6. WEBHOOKS (Stripe events - No Auth Required)
    'OPTIONS,POST api/v1/subscription/webhooks' => 'subscription/webhook',

    # 7. PLAN MANAGEMENT (Auth Required)
    'OPTIONS,POST api/v1/subscription/add-plan' => 'subscription/add-plan',
    'OPTIONS,GET api/v1/subscription/check-plan-id' => 'subscription/check-plan-id',

    # ===========================================
    # DEV VERSION OF SUBSCRIPTION ENDPOINTS
    # ===========================================

    # 0. TEST ENDPOINT (No Auth Required) - DEV
    'OPTIONS,GET api/v1/subscription/dev/test' => 'dev-subscription/dev-test',
    'OPTIONS,GET api/v1/subscription/dev/test-status-mapping' => 'dev-subscription/dev-test-status-mapping',
    'OPTIONS,GET api/v1/subscription/dev/test-webhook' => 'dev-subscription/dev-test-webhook',
    'OPTIONS,GET api/v1/subscription/dev/check-webhook-logs' => 'dev-subscription/dev-check-webhook-logs',
    'OPTIONS,GET api/v1/subscription/dev/test-stripe-status-update' => 'dev-subscription/dev-test-stripe-status-update',
    'OPTIONS,GET api/v1/subscription/dev/view-webhook-logs' => 'dev-subscription/dev-view-webhook-logs',
    'OPTIONS,GET api/v1/subscription/dev/test-logging' => 'dev-subscription/dev-test-logging',
    'OPTIONS,POST api/v1/subscription/dev/test-webhook-no-sig' => 'dev-subscription/dev-test-webhook-no-sig',
    'OPTIONS,GET api/v1/subscription/dev/check-db-entries' => 'dev-subscription/dev-check-db-entries',
    'OPTIONS,GET api/v1/subscription/dev/create-stripe-table' => 'dev-subscription/dev-create-stripe-table',
    'OPTIONS,GET api/v1/subscription/dev/check-user-db' => 'dev-subscription/dev-check-user-db',
    'OPTIONS,GET api/v1/subscription/dev/test-stripe-connection' => 'dev-subscription/dev-test-stripe-connection',
    'OPTIONS,GET api/v1/subscription/dev/test-get-user-active-subscription' => 'dev-subscription/dev-test-get-user-active-subscription',

    # 1. BROWSE & SELECT PLANS (Public - No Auth Required) - DEV
    'OPTIONS,GET api/v1/subscription/dev/plans' => 'dev-subscription/dev-plans',    

    # 2. CHECKOUT CALLBACKS (Public - No Auth Required - Called by Stripe) - DEV
    'OPTIONS,GET api/v1/subscription/dev/checkout-success' => 'dev-subscription/dev-checkout-success',
    'OPTIONS,GET api/v1/subscription/dev/checkout-cancel' => 'dev-subscription/dev-checkout-cancel',

    # 3. CHECK CURRENT SUBSCRIPTION STATUS (Auth Required) - DEV
    'OPTIONS,GET api/v1/subscription/dev/current-subscription' => 'dev-subscription/dev-current-subscription',
    'OPTIONS,GET api/v1/subscription/dev/details' => 'dev-subscription/dev-details',
    'OPTIONS,GET api/v1/subscription/dev/upcoming-invoice' => 'dev-subscription/dev-upcoming-invoice',

    # 4. SUBSCRIBE & CHECKOUT (Auth Required) - DEV
    'OPTIONS,POST api/v1/subscription/dev/select-plan' => 'dev-subscription/dev-select-plan',
    'OPTIONS,POST api/v1/subscription/dev/checkout' => 'dev-subscription/dev-checkout',

    # 4. MANAGE EXISTING SUBSCRIPTION (Auth Required) - DEV
    'OPTIONS,POST api/v1/subscription/dev/change-plan' => 'dev-subscription/dev-change-plan',
    'OPTIONS,POST api/v1/subscription/dev/update-payment-method' => 'dev-subscription/dev-update-payment-method',
    'OPTIONS,POST api/v1/subscription/dev/billing-portal' => 'dev-subscription/dev-billing-portal',

    # 5. CANCEL & REACTIVATE (Auth Required) - DEV
    'OPTIONS,POST api/v1/subscription/dev/cancel-subscription' => 'dev-subscription/dev-cancel-subscription',
    'OPTIONS,POST api/v1/subscription/dev/cancel' => 'dev-subscription/dev-cancel',
    'OPTIONS,POST api/v1/subscription/dev/reactivate' => 'dev-subscription/dev-reactivate',

    # 6. WEBHOOKS (Stripe events - No Auth Required) - DEV
    'OPTIONS,POST api/v1/subscription/dev/webhooks' => 'dev-subscription/dev-webhook',

    # 7. PLAN MANAGEMENT (Auth Required) - DEV
    'OPTIONS,POST api/v1/subscription/dev/add-plan' => 'dev-subscription/dev-add-plan',

];
