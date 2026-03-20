<?php

return [
    'stripe' => [
        // Stripe API Keys
        'publishable_key' => 'pk_test_...', // Replace with your Stripe publishable key
        'secret_key' => 'sk_test_...', // Replace with your Stripe secret key

        // Webhook Configuration
        'webhook_secret' => 'whsec_...', // Replace with your webhook secret

        // Default Currency
        'currency' => 'usd',

        // Checkout Configuration
        'checkout' => [
            'success_url' => 'https://yourdomain.com/subscription/success',
            'cancel_url' => 'https://yourdomain.com/subscription/cancel',
        ],

        // Billing Portal Configuration
        'billing_portal' => [
            'return_url' => 'https://yourdomain.com/account',
        ],

        // Trial Configuration
        'trial' => [
            'enabled' => true,
            'default_days' => 7,
        ],

        // Subscription Configuration
        'subscription' => [
            'allow_promotion_codes' => true,
            'payment_method_types' => ['card'],
        ],

        // Logging Configuration
        'logging' => [
            'enabled' => true,
            'level' => 'info',
        ],
    ],
];
