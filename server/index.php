<?php
//header("Access-Control-Allow-Origin: *");
//header("Access-Control-Request-Headers: *");
//header('Access-Control-Allow-Methods: GET, PUT, POST, DELETE, OPTIONS, PATCH');
//header('Access-Control-Max-Age: 3600');

// comment out the following two lines when deployed to production
defined('YII_DEBUG') or define('YII_DEBUG', true);
defined('YII_ENV') or define('YII_ENV', 'dev');

require __DIR__ . '/vendor/autoload.php';
require __DIR__ . '/vendor/yiisoft/yii2/Yii.php';

$config = require __DIR__ . '/config/web.php';

$configObj = (new yii\web\Application($config));

$configObj->run();