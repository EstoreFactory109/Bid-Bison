#!/bin/bash
set -e

# Generate local.php with actual values baked in (not getenv calls)
# PHP-FPM clears env vars by default, so we must write concrete values
cat > /var/www/server/local-config/local.php << EOPHP
<?php
define('DB_HOST', '${DB_HOST:-db}');
define('DB_PORT', '${DB_PORT:-3306}');
define('DB_USERNAME', '${DB_USERNAME:-root}');
define('DB_PASSWORD', '${DB_PASSWORD}');
define('DB_NAME', '${DB_NAME:-bidbison}');
define('ADMIN_EMAIL', '${ADMIN_EMAIL:-admin@bidbison.com}');
define('EMAIL_USERNAME', '${EMAIL_USERNAME}');
define('EMAIL_PASSWORD', '${EMAIL_PASSWORD}');
define('EMAIL_HOST', '${EMAIL_HOST:-smtp.gmail.com}');
define('EMAIL_PORT', '${EMAIL_PORT:-465}');
define('JWT_KEY', '${JWT_KEY:-change-this-in-production}');
define('JWT_ISSUER', '${JWT_ISSUER:-bidbison}');
define('JWT_AUDIENCE', '${JWT_AUDIENCE:-bidbison-client}');
define('JWT_ID', '${JWT_ID:-bidbison-jwt-id}');
define('FROM_EMAIL', '${FROM_EMAIL}');
define('CC_EMAIL', '${CC_EMAIL}');
define('APP_URL', '${APP_URL:-https://members.bidbison.com}');
define('PASSWORD_ENCRYPT_KEY', '${PASSWORD_ENCRYPT_KEY:-change-this}');
define('PASSWORD_ENCRYPT_IV', '${PASSWORD_ENCRYPT_IV:-change-this}');
define('LWA_APPLICATION_ID', '${LWA_APPLICATION_ID}');
define('LWA_CLIENT_ID', '${LWA_CLIENT_ID}');
define('LWA_CLIENT_SECRET', '${LWA_CLIENT_SECRET}');
define('LWA_ARN', '${LWA_ARN}');
define('LWA_RETURN_URL', '${LWA_RETURN_URL}');
define('AWS_ACCESS_KEY', '${AWS_ACCESS_KEY}');
define('AWS_SECRET_KEY', '${AWS_SECRET_KEY}');
define('AWS_REGION', '${AWS_REGION:-us-east-1}');
define('AWS_IAM_ACCESS_KEY', '${AWS_IAM_ACCESS_KEY}');
define('AWS_IAM_SECRET_KEY', '${AWS_IAM_SECRET_KEY}');
define('ADVERTISING_CLIENT_ID', '${ADVERTISING_CLIENT_ID}');
define('ADVERTISING_CLIENT_SECRET', '${ADVERTISING_CLIENT_SECRET}');
define('ADVERTISING_RETURN_URL', '${ADVERTISING_RETURN_URL}');
define('SELLER_ID', '${SELLER_ID}');
define('MARKETPLACE_ID', '${MARKETPLACE_ID:-ATVPDKIKX0DER}');
define('ACCESS_KEY_ID', '${ACCESS_KEY_ID}');
define('SECRET_KEY', '${SECRET_KEY}');
define('MWS_AUTH_TOKEN', '${MWS_AUTH_TOKEN}');
define('SERVICE_URL', '${SERVICE_URL:-https://mws.amazonservices.com/}');
define('MWS_CONFIG_FILE', __DIR__.'/amazon-mws-config.php');
define('ADVERTISING_CSV_FTP_HOST', '${ADVERTISING_CSV_FTP_HOST}');
define('ADVERTISING_CSV_FTP_USER', '${ADVERTISING_CSV_FTP_USER}');
define('ADVERTISING_CSV_FTP_PASSWORD', '${ADVERTISING_CSV_FTP_PASSWORD}');
define('APP_ENV_VALUE', '${APP_ENV:-production}');
EOPHP

# Wait for database to be ready
echo "Waiting for database..."
max_tries=30
count=0
until php -r "new PDO('mysql:host='.getenv('DB_HOST').';port='.getenv('DB_PORT'), getenv('DB_USERNAME'), getenv('DB_PASSWORD'));" 2>/dev/null; do
    count=$((count + 1))
    if [ $count -ge $max_tries ]; then
        echo "Database not ready after $max_tries attempts, starting anyway..."
        break
    fi
    echo "  Attempt $count/$max_tries - waiting 2s..."
    sleep 2
done
echo "Database connection ready."

# Run migrations using migrate-console config (no gii/debug modules)
echo "Running database migrations..."
php -r "
require __DIR__ . '/config/constant.php';
require __DIR__ . '/vendor/autoload.php';
require __DIR__ . '/vendor/yiisoft/yii2/Yii.php';
\$config = require __DIR__ . '/config/migrate-console.php';
\$app = new yii\console\Application(\$config);
exit(\$app->runAction('migrate', ['interactive' => false]));
" || echo "Migrations failed or already up to date"

# Start cron daemon in background
cron

echo "Starting PHP-FPM..."
exec "$@"
