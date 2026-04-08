<?php
$local = require __DIR__ . '/constant.php';
$params = require __DIR__ . '/params.php';
$db = require __DIR__ . '/db.php';
$modules = require __DIR__ . '/modules.php';
$apiRules = require __DIR__ . '/api-rules.php';

$config = [
    'id' => 'basic',
    'basePath' => dirname(__DIR__),
    'bootstrap' => ['log'],
    'aliases' => [
        '@bower' => '@vendor/bower-asset',
        '@npm'   => '@vendor/npm-asset',
    ],
    'components' => [
        'assetManager' => [
            'bundles' => [
                'kartik\form\ActiveFormAsset' => [
                    'bsDependencyEnabled' => false // do not load bootstrap assets for a specific asset bundle
                ],
                'yii\bootstrap4\BootstrapAsset' => [
                    'css' => [],
                ],
            ],
        ],
        'request' => [
            // !!! insert a secret key in the following (if it is empty) - this is required by cookie validation
            'cookieValidationKey' => 'WJAwSiWUZRGX-cmiDf-GwN_Ip_VcCTIv',
        ],
        'cache' => [
            'class' => 'yii\caching\FileCache',
        ],
        'user' => [
            'identityClass' => 'app\models\User',
            'enableAutoLogin' => true,
        ],
        'errorHandler' => [
            'errorAction' => 'site/error',
        ],
        'mailer' => [
            'class' => \yii\symfonymailer\Mailer::class,
            'useFileTransport' => false,
            'transport' => [
                'dsn' => 'smtps://' . urlencode(EMAIL_USERNAME) . ':' . urlencode(EMAIL_PASSWORD) . '@' . EMAIL_HOST . ':465',
            ],
        ],
        'log' => [
            'traceLevel' => YII_DEBUG ? 3 : 0,
            'targets' => [
                [
                    'class' => 'yii\log\FileTarget',
                    'levels' => ['error', 'warning'],
                ],
            ],
        ],
        'db' => $db,
        'urlManager' => [
            'enablePrettyUrl' => true,
            'showScriptName' => false,
            'rules' => $apiRules,
        ],
        'response' => [
            'format' => yii\web\Response::FORMAT_JSON
        ],
        'jwt' => [
            'class' => \sizeg\jwt\Jwt::class,
            'key' => JWT_KEY,
            // You have to configure ValidationData informing all claims you want to validate the token.
            'jwtValidationData' => \app\components\JwtValidationData::class,
        ],
        'jwtService' => [
            'class' => \app\components\JwtService::class,
        ],
    ],
    'modules' => $modules,
    'on beforeAction' => function ($event) use ($db) {
        $userData = \Yii::$app->jwtService->getUserData();
        if ($userData && !empty($userData->user_type) && ($userData->user_type != \app\models\User::ROLE_SUPER_ADMIN)) {
            try {
                $dbHelper = new \app\components\DbHelper();
                $dbConnection = $dbHelper->getDynamicDbConnection($userData->db_name);
                \Yii::$app->params['loggedUserData'] = ['user' => $userData, 'userDbConnection' => $dbConnection];
            } catch (\Exception $e) {
                \Yii::error('Dynamic DB connection failed: ' . $e->getMessage(), __METHOD__);
                \Yii::$app->params['loggedUserData'] = ['user' => $userData, 'userDbConnection' => $db];
            }
        } else {
            \Yii::$app->params['loggedUserData'] = ['user' => $userData, 'userDbConnection' => $db];
        }
        \Yii::$app->controller->enableCsrfValidation = false;
        \Yii::$app->controller->attachBehavior(
            'corsFilter',
            [
                'class' => \yii\filters\Cors::class,
                'cors' => [
                    'Origin' => ['http://localhost', 'http://localhost:5173', 'http://localhost:3000', 'http://127.0.0.1:5173', 'http://127.0.0.1:80', 'http://192.168.114.48', 'https://members.bidbison.com', 'https://api.bidbison.com'],
                    'Access-Control-Request-Method' => ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'],
                    'Access-Control-Allow-Credentials' => true,
                    'Access-Control-Request-Headers' => ['*'],
                    'Access-Control-Max-Age' => 3600,   // Cache (seconds)
                ],
            ]
        );
        \Yii::$app->controller->attachBehavior(
            'authenticator',
            [
                'class' => \sizeg\jwt\JwtHttpBearerAuth::class,
                'optional' => [
                    'index',
                    'error',
                    'login',
                    'sign-up',
                    'check-verification-code',
                    'check-migration-status',
                    'forgot-password',
                    'reset-password',
                    'get-country',
                    'create-report-logs',
                    'process-report-logs',
                    'advertising-process-logs',
                    'create-advertising-logs',
                    'sp-campaigns-report-export',
                    'sp-advertised-product-report-export',
                    'sp-ad-group-report-export',
                    'sp-keywords-report-export',
                    'sp-search-term-report-export',
                    'sp-targeting-report-export',
                    'sp-campaign-placement-report-export',
                    'sp-purchased-product-report-export',
                    'sb-campaigns-report-export',
                    'sb-ad-group-report-export',
                    'sb-keywords-report-export',
                    'sb-purchased-product-report-export',
                    'sb-campaign-placement-report-export',
                    'sb-targeting-report-export',
                    'sd-campaigns-report-export',
                    'sd-ad-group-report-export',
                    'sd-targeting-report-export',
                    'sd-advertised-product-report-export',
                    'sd-purchased-product-report-export',
                    'st-campaigns-report-export',
                    'st-targeting-report-export',
                    'product-report-export',
                    'campaign-report-export',
                    'user-token',
                    'sync-targeting-data',
                    'subscription/plans',
                    'subscription/checkout',
                    'subscription/billing-portal',
                    'subscription/cancel',
                    'subscription/webhook',
                    'dev-webhook',
                    'dev-test-webhook',
                    'dev-test-webhook-no-sig',
                    'dev-check-db-entries',
                    'dev-create-stripe-table',
                    'dev-check-user-db',
                    'dev-delete-main-stripe-table',
                    'dev-update-payment-method',
                    'dev-cancel-subscription',
                    'dev-test-stripe-connection',
                    'dev-test-get-user-active-subscription',
                    'subscription/change-plan',
                    'subscription/reactivate',
                    'subscription/current-subscription',
                    'subscription/details',
                    'subscription/upcoming-invoice',
                    'subscription/select-plan',
                    'subscription/change-plan',
                    'subscription/cancel-subscription',
                    'subscription/update-payment-method',
                    'subscription/dev/webhook',
                    'plans',
                    'checkout',
                    'billing-portal',
                    'checkout-cancel',
                    'dev-checkout-cancel',
                    'checkout-success', 
                    'dev-checkout-success',
                    'webhook',
                    'dev-webhook',  
                    'change-plan',
                    'reactivate',
                    'details',
                    'upcoming-invoice',
                    'current-subscription',
                    'select-plan',
                    'cancel-subscription',
                    'update-payment-method',
                  
                ],
            ]
        );

        return true;
    },
    'params' => $params,
];

if (YII_ENV_DEV) {
    // configuration adjustments for 'dev' environment
    $config['bootstrap'][] = 'debug';
    $config['modules']['debug'] = [
        'class' => 'yii\debug\Module',
        // uncomment the following to add your IP if you are not connecting from localhost.
        //'allowedIPs' => ['127.0.0.1', '::1'],
    ];

    $config['bootstrap'][] = 'gii';
    $config['modules']['gii'] = [
        'class' => 'yii\gii\Module',
        // uncomment the following to add your IP if you are not connecting from localhost.
        //'allowedIPs' => ['127.0.0.1', '::1'],
    ];
}

return $config;
