<?php

// Load local config first so APP_ENV_VALUE is available
require_once __DIR__ . '/../local-config/local.php';
$isProduction = (defined('APP_ENV_VALUE') && APP_ENV_VALUE === 'production') || getenv('APP_ENV') === 'production' || getenv('YII_ENV') === 'prod';
defined('YII_DEBUG') or define('YII_DEBUG', !$isProduction);
defined('YII_ENV') or define('YII_ENV', $isProduction ? 'prod' : 'dev');

$allowedOrigins = [
    'http://localhost:5173',
    'http://localhost:3000',
    'http://localhost',
    'http://127.0.0.1:5173',
    'http://127.0.0.1:80',
    'https://members.bidbison.com',
];

$appUrl = getenv('APP_URL');
if ($appUrl && !in_array($appUrl, $allowedOrigins)) {
    $allowedOrigins[] = $appUrl;
}

$origin = $_SERVER['HTTP_ORIGIN'] ?? '';
if (in_array($origin, $allowedOrigins)) {
    header('Access-Control-Allow-Origin: ' . $origin);
} elseif (!$isProduction) {
    header('Access-Control-Allow-Origin: ' . ($origin ?: 'http://localhost:5173'));
}
header('Access-Control-Allow-Credentials: true');
header('Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, HEAD, OPTIONS');
header('Access-Control-Allow-Headers: Authorization, Content-Type, X-Requested-With, Accept');
header('Access-Control-Max-Age: 3600');

// Respond immediately to preflight OPTIONS requests
if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
    http_response_code(200);
    exit();
}

require __DIR__ . '/../vendor/autoload.php';
require __DIR__ . '/../vendor/yiisoft/yii2/Yii.php';

$config = require __DIR__ . '/../config/web.php';

(new yii\web\Application($config))->run();
