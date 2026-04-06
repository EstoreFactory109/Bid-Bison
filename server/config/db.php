<?php

$dbPort = defined('DB_PORT') ? DB_PORT : '3306'; // Default to 3306 if not defined

return [
    'class' => 'yii\db\Connection',
    'dsn' => 'mysql:host='.DB_HOST.';port='.$dbPort.';dbname='.DB_NAME,
    'username' => DB_USERNAME,
    'password' => DB_PASSWORD,
    'charset' => 'utf8',
    'attributes' => [
        PDO::ATTR_TIMEOUT => 5,
    ],

    // Schema cache options (for production environment)
    //'enableSchemaCache' => true,
    //'schemaCacheDuration' => 60,
    //'schemaCache' => 'cache',
];
