#!/bin/bash
set -e

# Generate local.php from environment variables
cat > /var/www/server/local-config/local.php << 'EOPHP'
<?php
define('DB_HOST', getenv('DB_HOST') ?: 'db');
define('DB_PORT', getenv('DB_PORT') ?: '3306');
define('DB_USERNAME', getenv('DB_USERNAME') ?: 'root');
define('DB_PASSWORD', getenv('DB_PASSWORD') ?: '');
define('DB_NAME', getenv('DB_NAME') ?: 'bidbison');
define('ADMIN_EMAIL', getenv('ADMIN_EMAIL') ?: 'admin@bidbison.com');
define('EMAIL_USERNAME', getenv('EMAIL_USERNAME') ?: '');
define('EMAIL_PASSWORD', getenv('EMAIL_PASSWORD') ?: '');
define('EMAIL_HOST', getenv('EMAIL_HOST') ?: 'smtp.gmail.com');
define('EMAIL_PORT', getenv('EMAIL_PORT') ?: '465');
define('JWT_KEY', getenv('JWT_KEY') ?: 'change-this-in-production');
define('JWT_ISSUER', getenv('JWT_ISSUER') ?: 'bidbison');
define('JWT_AUDIENCE', getenv('JWT_AUDIENCE') ?: 'bidbison-client');
define('JWT_ID', getenv('JWT_ID') ?: 'bidbison-jwt-id');
define('FROM_EMAIL', getenv('FROM_EMAIL') ?: '');
define('CC_EMAIL', getenv('CC_EMAIL') ?: '');
define('APP_URL', getenv('APP_URL') ?: 'https://members.bidbison.com');
define('PASSWORD_ENCRYPT_KEY', getenv('PASSWORD_ENCRYPT_KEY') ?: 'change-this');
define('PASSWORD_ENCRYPT_IV', getenv('PASSWORD_ENCRYPT_IV') ?: 'change-this');
define('LWA_APPLICATION_ID', getenv('LWA_APPLICATION_ID') ?: '');
define('LWA_CLIENT_ID', getenv('LWA_CLIENT_ID') ?: '');
define('LWA_CLIENT_SECRET', getenv('LWA_CLIENT_SECRET') ?: '');
define('LWA_ARN', getenv('LWA_ARN') ?: '');
define('LWA_RETURN_URL', getenv('LWA_RETURN_URL') ?: '');
define('AWS_ACCESS_KEY', getenv('AWS_ACCESS_KEY') ?: '');
define('AWS_SECRET_KEY', getenv('AWS_SECRET_KEY') ?: '');
define('AWS_REGION', getenv('AWS_REGION') ?: 'us-east-1');
define('AWS_IAM_ACCESS_KEY', getenv('AWS_IAM_ACCESS_KEY') ?: '');
define('AWS_IAM_SECRET_KEY', getenv('AWS_IAM_SECRET_KEY') ?: '');
define('ADVERTISING_CLIENT_ID', getenv('ADVERTISING_CLIENT_ID') ?: '');
define('ADVERTISING_CLIENT_SECRET', getenv('ADVERTISING_CLIENT_SECRET') ?: '');
define('ADVERTISING_RETURN_URL', getenv('ADVERTISING_RETURN_URL') ?: '');
define('SELLER_ID', getenv('SELLER_ID') ?: '');
define('MARKETPLACE_ID', getenv('MARKETPLACE_ID') ?: 'ATVPDKIKX0DER');
define('ACCESS_KEY_ID', getenv('ACCESS_KEY_ID') ?: '');
define('SECRET_KEY', getenv('SECRET_KEY') ?: '');
define('MWS_AUTH_TOKEN', getenv('MWS_AUTH_TOKEN') ?: '');
define('SERVICE_URL', getenv('SERVICE_URL') ?: 'https://mws.amazonservices.com/');
define('MWS_CONFIG_FILE', __DIR__.'/amazon-mws-config.php');
define('ADVERTISING_CSV_FTP_HOST', getenv('ADVERTISING_CSV_FTP_HOST') ?: '');
define('ADVERTISING_CSV_FTP_USER', getenv('ADVERTISING_CSV_FTP_USER') ?: '');
define('ADVERTISING_CSV_FTP_PASSWORD', getenv('ADVERTISING_CSV_FTP_PASSWORD') ?: '');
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

# Run migrations
echo "Running database migrations..."
php yii migrate --interactive=0 || echo "Migrations failed or already up to date"

# Start cron daemon in background
cron

echo "Starting PHP-FPM..."
exec "$@"
