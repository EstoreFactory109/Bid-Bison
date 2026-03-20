<?php

$defaultParams = [
    'adminEmail' => 'admin@example.com',
    'senderEmail' => 'noreply@example.com',
    'senderName' => 'Example.com mailer',
    'loggedUserData' => null,
];

$authControllerParams = [
    'USER_DATA_FOUND' => 'User data found.',
    'USER_DATA_NOT_FOUND' => 'User data not found.',
    'INVALID_USERNAME_OR_PASSWORD' => 'Incorrect username or password.',
    'INVALID_DATA' => 'Please provide valid data.',
    'TRY_AGAIN' => 'Something went wrong. Please try again.',
];

$userControllerParams = [
    'VALIDATION_FAILED' => 'Validation failed',
    'USER_SIGN_UP_SUCCESS' => 'User sign up is successfully.',
    'USER_SIGN_UP_FAIL' => 'User sign up is failed.',
];

// Environment-based Stripe configuration
$isLive = defined('YII_ENV_PROD') ? YII_ENV_PROD : true; // true for production, false for local/development

$stripeParams = [
    'stripe' => [
        // Live/Production keys
        'live' => [
            'publishable_key' => 'pk_live_51NQrXZLOwYZc7CZ3qkNVghLLAkB8zlZ6FzrNDqPPQWjoCG3jXfCHg2GtfDrcvW5fmNZvgJOBuVG7eqxsLllwgXxx00LJhG5632',
            'secret_key' => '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',
            'webhook_secret' => 'we_1S2ZJ1LOwYZc7CZ3uLkgJJdL',
            'checkout' => [
                'success_url' => 'https://members.bidbison.com/subscription/checkout-success',
                'cancel_url' => 'https://members.bidbison.com/subscription/checkout-cancel',
            ],
            'billing_portal' => [
                'return_url' => 'https://members.bidbison.com/settings',
            ],
        ],
        // Test/Development keys
        'test' => [
            'publishable_key' => 'pk_test_51RZ988Q1eOGaOv8feKNTFIINpHnRceHbvn9EGD0dOHjd1ulIbShKFApRFLFFcxZr3a5ZnXwEX5b0r0Sxapk4k5eX00gEq5lYl3', // Replace with your test publishable key
            'secret_key' => 'sk_test_51RZ988Q1eOGaOv8flGzahizi0KV4MmC4yaq8BBjC7VB30Wtkdncj1C4Yr6rE1ZTHHTkFbuqDrIL9rtZhp3TubI8D00bq1bnAHw', // Replace with your test secret key
            'webhook_secret' => 'whsec_OEtgcdiqPv87s5BnweH1u9DLHBU8NifP', // Replace with your test webhook secret
            'checkout' => [
                'success_url' => 'https://members.bidbison.com/subscription/dev/checkout-success',
                'cancel_url' => 'https://members.bidbison.com/subscription/dev/checkout-cancel',
            ],
            'billing_portal' => [
                'return_url' => 'https://members.bidbison.com/settings',
            ],
        ],
        'currency' => 'usd',
        // 'checkout' => [
        //     'success_url' => $isLive ? 'https://members.bidbison.com/subscription/checkout-success' : 'http://localhost/esf-ppc-tool-php/subscription/checkout-success',
        //     'cancel_url' => $isLive ? 'https://members.bidbison.com/subscription/checkout-cancel' : 'http://localhost/esf-ppc-tool-php/subscription/checkout-cancel',
        // ],
        // 'billing_portal' => [
        //     'return_url' => $isLive ? 'https://members.bidbison.com/settings' : 'http://localhost/esf-ppc-tool-php/settings',
        // ],
        'trial' => [
            'enabled' => true,
            'default_days' => 7,
        ],
        'subscription' => [
            'allow_promotion_codes' => true,
            'payment_method_types' => ['card'],
        ],
        'logging' => [
            'enabled' => true,
            'level' => 'info',
        ],
        'environment' => $isLive ? 'live' : 'test', // Track current environment
    ],
];

// Merge arrays properly, preserving nested structure
$result = $defaultParams;
$result = array_merge($result, $authControllerParams);
$result = array_merge($result, $userControllerParams);
$result = array_merge_recursive($result, $stripeParams);
return $result;
