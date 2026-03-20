<?php
/**
 * Stripe Webhook Testing Script
 * 
 * This script helps you test all webhook events locally
 * before configuring them in Stripe Dashboard.
 */

// Configuration
$webhookUrl = 'https://yourdomain.com/api/v1/subscription/webhook';
$webhookSecret = 'whsec_your_webhook_secret_here'; // Replace with actual secret

/**
 * Generate Stripe webhook signature
 */
function generateWebhookSignature($payload, $secret, $timestamp = null)
{
    if ($timestamp === null) {
        $timestamp = time();
    }
    
    $signedPayload = $timestamp . '.' . $payload;
    $signature = hash_hmac('sha256', $signedPayload, $secret);
    
    return "t={$timestamp},v1={$signature}";
}

/**
 * Test webhook event
 */
function testWebhookEvent($eventType, $eventData, $webhookUrl, $webhookSecret)
{
    $payload = json_encode([
        'id' => 'evt_test_' . uniqid(),
        'object' => 'event',
        'api_version' => '2020-08-27',
        'created' => time(),
        'data' => [
            'object' => $eventData
        ],
        'livemode' => false,
        'pending_webhooks' => 1,
        'request' => [
            'id' => 'req_test_' . uniqid(),
            'idempotency_key' => null
        ],
        'type' => $eventType
    ]);
    
    $signature = generateWebhookSignature($payload, $webhookSecret);
    
    $ch = curl_init();
    curl_setopt($ch, CURLOPT_URL, $webhookUrl);
    curl_setopt($ch, CURLOPT_POST, true);
    curl_setopt($ch, CURLOPT_POSTFIELDS, $payload);
    curl_setopt($ch, CURLOPT_HTTPHEADER, [
        'Content-Type: application/json',
        'Stripe-Signature: ' . $signature,
        'User-Agent: Stripe/v1 WebhookTesting/1.0'
    ]);
    curl_setopt($ch, CURLOPT_RETURNTRANSFER, true);
    curl_setopt($ch, CURLOPT_SSL_VERIFYPEER, false);
    curl_setopt($ch, CURLOPT_TIMEOUT, 30);
    
    $response = curl_exec($ch);
    $httpCode = curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $error = curl_error($ch);
    curl_close($ch);
    
    echo "=== Testing: {$eventType} ===\n";
    echo "HTTP Code: {$httpCode}\n";
    echo "Response: {$response}\n";
    if ($error) {
        echo "cURL Error: {$error}\n";
    }
    echo "\n";
    
    return [
        'success' => $httpCode === 200,
        'http_code' => $httpCode,
        'response' => $response,
        'error' => $error
    ];
}

// Test Events Data
$testEvents = [
    'checkout.session.completed' => [
        'id' => 'cs_test_' . uniqid(),
        'object' => 'checkout.session',
        'amount_total' => 1999,
        'currency' => 'usd',
        'customer' => 'cus_test_' . uniqid(),
        'subscription' => 'sub_test_' . uniqid(),
        'status' => 'complete',
        'payment_status' => 'paid'
    ],
    
    'customer.subscription.created' => [
        'id' => 'sub_test_' . uniqid(),
        'object' => 'subscription',
        'status' => 'active',
        'customer' => 'cus_test_' . uniqid(),
        'current_period_start' => time(),
        'current_period_end' => time() + (30 * 24 * 60 * 60),
        'trial_end' => null,
        'cancel_at_period_end' => false,
        'items' => [
            'data' => [
                [
                    'id' => 'si_test_' . uniqid(),
                    'price' => [
                        'id' => 'price_test_' . uniqid(),
                        'product' => 'prod_test_' . uniqid()
                    ]
                ]
            ]
        ]
    ],
    
    'customer.subscription.updated' => [
        'id' => 'sub_test_' . uniqid(),
        'object' => 'subscription',
        'status' => 'active',
        'customer' => 'cus_test_' . uniqid(),
        'current_period_start' => time(),
        'current_period_end' => time() + (30 * 24 * 60 * 60),
        'cancel_at_period_end' => false,
        'items' => [
            'data' => [
                [
                    'id' => 'si_test_' . uniqid(),
                    'price' => [
                        'id' => 'price_test_' . uniqid(),
                        'product' => 'prod_test_' . uniqid()
                    ]
                ]
            ]
        ]
    ],
    
    'customer.subscription.deleted' => [
        'id' => 'sub_test_' . uniqid(),
        'object' => 'subscription',
        'status' => 'canceled',
        'customer' => 'cus_test_' . uniqid(),
        'canceled_at' => time(),
        'cancel_at_period_end' => false
    ],
    
    'invoice.payment_succeeded' => [
        'id' => 'in_test_' . uniqid(),
        'object' => 'invoice',
        'amount_paid' => 1999,
        'currency' => 'usd',
        'customer' => 'cus_test_' . uniqid(),
        'subscription' => 'sub_test_' . uniqid(),
        'status' => 'paid',
        'number' => 'INV-' . uniqid(),
        'attempt_count' => 1
    ],
    
    'invoice.payment_failed' => [
        'id' => 'in_test_' . uniqid(),
        'object' => 'invoice',
        'amount_due' => 1999,
        'currency' => 'usd',
        'customer' => 'cus_test_' . uniqid(),
        'subscription' => 'sub_test_' . uniqid(),
        'status' => 'open',
        'number' => 'INV-' . uniqid(),
        'attempt_count' => 1,
        'next_payment_attempt' => time() + (24 * 60 * 60)
    ],
    
    'customer.subscription.trial_will_end' => [
        'id' => 'sub_test_' . uniqid(),
        'object' => 'subscription',
        'status' => 'trialing',
        'customer' => 'cus_test_' . uniqid(),
        'trial_end' => time() + (3 * 24 * 60 * 60),
        'current_period_end' => time() + (3 * 24 * 60 * 60)
    ],
    
    'invoice.payment_action_required' => [
        'id' => 'in_test_' . uniqid(),
        'object' => 'invoice',
        'amount_due' => 1999,
        'currency' => 'usd',
        'customer' => 'cus_test_' . uniqid(),
        'subscription' => 'sub_test_' . uniqid(),
        'status' => 'open',
        'payment_intent' => 'pi_test_' . uniqid()
    ],
    
    'customer.created' => [
        'id' => 'cus_test_' . uniqid(),
        'object' => 'customer',
        'email' => 'test@example.com',
        'name' => 'Test Customer',
        'created' => time()
    ],
    
    'payment_method.attached' => [
        'id' => 'pm_test_' . uniqid(),
        'object' => 'payment_method',
        'customer' => 'cus_test_' . uniqid(),
        'type' => 'card',
        'card' => [
            'brand' => 'visa',
            'last4' => '4242'
        ]
    ]
];

// Main testing function
function runWebhookTests($webhookUrl, $webhookSecret, $testEvents)
{
    echo "🚀 Stripe Webhook Testing Suite\n";
    echo "================================\n\n";
    
    echo "📡 Webhook URL: {$webhookUrl}\n";
    echo "🔑 Webhook Secret: " . substr($webhookSecret, 0, 10) . "...\n\n";
    
    $results = [];
    $successCount = 0;
    $totalCount = count($testEvents);
    
    foreach ($testEvents as $eventType => $eventData) {
        $result = testWebhookEvent($eventType, $eventData, $webhookUrl, $webhookSecret);
        $results[$eventType] = $result;
        
        if ($result['success']) {
            $successCount++;
        }
        
        // Small delay between requests
        usleep(500000); // 0.5 seconds
    }
    
    // Summary
    echo "📊 Test Summary\n";
    echo "===============\n";
    echo "Total Events: {$totalCount}\n";
    echo "Successful: {$successCount}\n";
    echo "Failed: " . ($totalCount - $successCount) . "\n";
    echo "Success Rate: " . round(($successCount / $totalCount) * 100, 2) . "%\n\n";
    
    // Detailed results
    echo "📋 Detailed Results\n";
    echo "==================\n";
    foreach ($results as $eventType => $result) {
        $status = $result['success'] ? '✅' : '❌';
        echo "{$status} {$eventType}: HTTP {$result['http_code']}\n";
        
        if (!$result['success']) {
            echo "   Error: {$result['error']}\n";
            echo "   Response: {$result['response']}\n";
        }
    }
    
    return $results;
}

// Run tests if script is executed directly
if (php_sapi_name() === 'cli' || isset($_GET['run_tests'])) {
    if (empty($webhookSecret) || $webhookSecret === 'whsec_your_webhook_secret_here') {
        echo "❌ Error: Please update the webhook secret in this script\n";
        echo "Current value: {$webhookSecret}\n";
        echo "Expected format: whsec_abc123...\n";
        exit(1);
    }
    
    if (empty($webhookUrl) || $webhookUrl === 'https://yourdomain.com/api/v1/subscription/webhook') {
        echo "❌ Error: Please update the webhook URL in this script\n";
        echo "Current value: {$webhookUrl}\n";
        exit(1);
    }
    
    $results = runWebhookTests($webhookUrl, $webhookSecret, $testEvents);
    
    // Exit with appropriate code
    $failedCount = count($testEvents) - array_sum(array_column($results, 'success'));
    exit($failedCount > 0 ? 1 : 0);
}

// Web interface for testing
if (php_sapi_name() !== 'cli') {
    ?>
    <!DOCTYPE html>
    <html lang="en">
    <head>
        <meta charset="UTF-8">
        <meta name="viewport" content="width=device-width, initial-scale=1.0">
        <title>Stripe Webhook Testing</title>
        <style>
            body { font-family: Arial, sans-serif; margin: 20px; }
            .container { max-width: 800px; margin: 0 auto; }
            .header { background: #6772e5; color: white; padding: 20px; border-radius: 8px; }
            .form-group { margin: 20px 0; }
            label { display: block; margin-bottom: 5px; font-weight: bold; }
            input[type="text"] { width: 100%; padding: 10px; border: 1px solid #ddd; border-radius: 4px; }
            button { background: #6772e5; color: white; padding: 12px 24px; border: none; border-radius: 4px; cursor: pointer; }
            button:hover { background: #5469d4; }
            .results { margin-top: 20px; padding: 20px; background: #f5f5f5; border-radius: 4px; }
            .success { color: #28a745; }
            .error { color: #dc3545; }
        </style>
    </head>
    <body>
        <div class="container">
            <div class="header">
                <h1>🔔 Stripe Webhook Testing Tool</h1>
                <p>Test all webhook events before configuring in Stripe Dashboard</p>
            </div>
            
            <form method="GET">
                <div class="form-group">
                    <label for="webhook_url">Webhook URL:</label>
                    <input type="text" id="webhook_url" name="webhook_url" 
                           value="<?php echo htmlspecialchars($webhookUrl); ?>" required>
                </div>
                
                <div class="form-group">
                    <label for="webhook_secret">Webhook Secret:</label>
                    <input type="text" id="webhook_secret" name="webhook_secret" 
                           value="<?php echo htmlspecialchars($webhookSecret); ?>" required>
                </div>
                
                <button type="submit" name="run_tests">🚀 Run Webhook Tests</button>
            </form>
            
            <?php if (isset($_GET['run_tests'])): ?>
                <div class="results">
                    <h2>Test Results</h2>
                    <pre><?php 
                        // Update variables with form values
                        $webhookUrl = $_GET['webhook_url'];
                        $webhookSecret = $_GET['webhook_secret'];
                        
                        // Run tests
                        ob_start();
                        $results = runWebhookTests($webhookUrl, $webhookSecret, $testEvents);
                        $output = ob_get_clean();
                        echo htmlspecialchars($output);
                    ?></pre>
                </div>
            <?php endif; ?>
        </div>
    </body>
    </html>
    <?php
}
?>
