# Bid Bison - Setup & Deployment Guide

## Table of Contents

- [Project Structure](#project-structure)
- [Local Development Setup (macOS)](#local-development-setup-macos)
  - [Prerequisites](#prerequisites)
  - [Installing PHP 8.2](#installing-php-82)
  - [Installing PHP Dependencies](#installing-php-dependencies)
  - [Fixing JWT Library for PHP 8.2](#fixing-jwt-library-for-php-82)
  - [Creating Local Config](#creating-local-config)
  - [Setting Up Client Environment](#setting-up-client-environment)
  - [Installing Client Dependencies](#installing-client-dependencies)
  - [Starting the App Locally](#starting-the-app-locally)
  - [Running User Migrations Locally](#running-user-migrations-locally)
  - [Local Background Tasks](#local-background-tasks)
- [Production Deployment (Ubuntu EC2)](#production-deployment-ubuntu-ec2)
  - [Installing System Dependencies](#installing-system-dependencies)
  - [Installing Composer](#installing-composer)
  - [Installing Node.js and Yarn](#installing-nodejs-and-yarn)
  - [Cloning the Repository](#cloning-the-repository)
  - [Installing PHP Dependencies (Production)](#installing-php-dependencies-production)
  - [Setting Console to Production Mode](#setting-console-to-production-mode)
  - [Fixing JWT Library (Production)](#fixing-jwt-library-production)
  - [Creating Production Config](#creating-production-config)
  - [Setting File Permissions](#setting-file-permissions)
  - [Running Database Migrations](#running-database-migrations)
  - [Building the Client](#building-the-client)
  - [Configuring Nginx for API](#configuring-nginx-for-api)
  - [Configuring Nginx for Client](#configuring-nginx-for-client)
  - [Enabling Nginx Sites](#enabling-nginx-sites)
  - [Pointing DNS](#pointing-dns)
  - [Installing SSL Certificates](#installing-ssl-certificates)
  - [Setting Up Cron Jobs](#setting-up-cron-jobs)
  - [Starting and Enabling Services](#starting-and-enabling-services)
- [How It All Works](#how-it-all-works)
  - [Request Flow](#request-flow)
  - [Signup Flow](#signup-flow)
  - [What Runs in Production](#what-runs-in-production)
  - [Key Cron Jobs](#key-cron-jobs)
- [Deploying Updates](#deploying-updates)
  - [Backend Only Changes](#backend-only-changes)
  - [Frontend Only Changes](#frontend-only-changes)
  - [Both Backend and Frontend Changes](#both-backend-and-frontend-changes)
  - [Reminders After Deploying](#reminders-after-deploying)
- [Logs and Debugging](#logs-and-debugging)
  - [Checking Service Status](#checking-service-status)
  - [Viewing Logs](#viewing-logs)
  - [Debugging Tips](#debugging-tips)
- [Common Commands](#common-commands)
  - [Restarting Services](#restarting-services)
  - [Running Migrations Manually](#running-migrations-manually)
  - [Running User Migrations Manually](#running-user-migrations-manually)
  - [Rebuilding Client](#rebuilding-client)
- [Important Notes](#important-notes)

---

## Project Structure

```
/Bid-Bison/
  server/     - PHP Yii2 API (backend)
  client/     - React + Vite (frontend)
  nginx/      - Nginx config (used by Docker only)
```

---

## Local Development Setup (macOS)

### Prerequisites

- PHP 8.2
- MySQL 8.0
- Node.js 20+
- Yarn
- Composer

### Installing PHP 8.2

```bash
brew install php@8.2
brew install composer
```

Make sure PHP 8.2 is active:

```bash
export PATH="/opt/homebrew/opt/php@8.2/bin:$PATH"
```

Make it permanent:

```bash
echo 'export PATH="/opt/homebrew/opt/php@8.2/bin:$PATH"' >> ~/.zshrc
```

Verify:

```bash
php -v
# Should show PHP 8.2.x
```

### Installing PHP Dependencies

```bash
cd server
/opt/homebrew/opt/php@8.2/bin/php /opt/homebrew/bin/composer install --ignore-platform-reqs
```

### Fixing JWT Library for PHP 8.2

The `lcobucci/jwt` 3.3.3 library needs a fix for PHP 8.2. Open this file:

```
server/vendor/lcobucci/jwt/src/Claim/Basic.php
```

Find this line (around line 63):

```php
public function jsonSerialize()
```

Add this line directly above it:

```php
#[\ReturnTypeWillChange]
```

So it looks like:

```php
#[\ReturnTypeWillChange]
public function jsonSerialize()
```

### Creating Local Config

Copy the template:

```bash
cp server/local-config/local.php-dist server/local-config/local.php
```

Edit `server/local-config/local.php` with your values:

```php
<?php
define('DB_HOST', 'your-db-host');
define('DB_PORT', '3306');
define('DB_USERNAME', 'your-db-user');
define('DB_PASSWORD', 'your-db-password');
define('DB_NAME', 'your-db-name');
define('ADMIN_EMAIL', 'admin@bidbison.com');
define('EMAIL_USERNAME', 'your-email@gmail.com');
define('EMAIL_PASSWORD', 'your-app-password');
define('EMAIL_HOST', 'smtp.gmail.com');
define('EMAIL_PORT', '465');
define('JWT_KEY', 'your-jwt-secret-key');
define('JWT_ISSUER', 'bidbison');
define('JWT_AUDIENCE', 'bidbison-client');
define('JWT_ID', 'bidbison-jwt-id');
define('FROM_EMAIL', 'your-from-email@gmail.com');
define('CC_EMAIL', 'your-cc-email@gmail.com');
define('APP_URL', 'http://localhost:3000');
define('PASSWORD_ENCRYPT_KEY', 'your-encrypt-key');
define('PASSWORD_ENCRYPT_IV', 'your-encrypt-iv');
define('LWA_APPLICATION_ID', '');
define('LWA_CLIENT_ID', '');
define('LWA_CLIENT_SECRET', '');
define('LWA_ARN', '');
define('LWA_RETURN_URL', '');
define('AWS_ACCESS_KEY', '');
define('AWS_SECRET_KEY', '');
define('AWS_REGION', 'us-east-1');
define('AWS_IAM_ACCESS_KEY', '');
define('AWS_IAM_SECRET_KEY', '');
define('ADVERTISING_CLIENT_ID', '');
define('ADVERTISING_CLIENT_SECRET', '');
define('ADVERTISING_RETURN_URL', '');
define('SELLER_ID', '');
define('MARKETPLACE_ID', 'ATVPDKIKX0DER');
define('ACCESS_KEY_ID', '');
define('SECRET_KEY', '');
define('MWS_AUTH_TOKEN', '');
define('SERVICE_URL', 'https://mws.amazonservices.com/');
define('MWS_CONFIG_FILE', __DIR__.'/amazon-mws-config.php');
define('ADVERTISING_CSV_FTP_HOST', '');
define('ADVERTISING_CSV_FTP_USER', '');
define('ADVERTISING_CSV_FTP_PASSWORD', '');
define('APP_ENV_VALUE', 'development');
```

**Important:** Every `define()` line must end with a semicolon (`;`).

### Setting Up Client Environment

Create `client/.env.local`:

```
VITE_API_URL=http://localhost:8000/api/v1/
VITE_PHOTO_URL=http://localhost:8000
```

### Installing Client Dependencies

```bash
cd client
yarn install
```

### Starting the App Locally

Open two terminal tabs:

**Tab 1 - Backend:**

```bash
cd server
/opt/homebrew/opt/php@8.2/bin/php yii serve --port=8000
```

**Tab 2 - Frontend:**

```bash
cd client
yarn dev
```

The client runs at `http://localhost:5173` and the API at `http://localhost:8000`.

### Running User Migrations Locally

After creating a new user account, run this in a third terminal:

```bash
cd server
/opt/homebrew/opt/php@8.2/bin/php yii user-migration/run
```

This creates the tables in the new user's database. In production this runs automatically every minute via cron.

### Local Background Tasks

```bash
# Run all scheduled tasks once
cd server
/opt/homebrew/opt/php@8.2/bin/php yii schedule/run --scheduleFile=@console/config/schedule.php

# Run a specific background task
/opt/homebrew/opt/php@8.2/bin/php yii report/log/update-pending-count
/opt/homebrew/opt/php@8.2/bin/php yii product-report/sync-images
```

---

## Production Deployment (Ubuntu EC2)

### Installing System Dependencies

```bash
sudo apt update
sudo add-apt-repository ppa:ondrej/php -y
sudo apt install php8.2-fpm php8.2-mysql php8.2-mbstring php8.2-intl php8.2-zip php8.2-gd php8.2-xml php8.2-curl php8.2-bcmath php8.2-redis php8.2-opcache nginx unzip git -y
```

### Installing Composer

```bash
curl -sS https://getcomposer.org/installer | php && sudo mv composer.phar /usr/local/bin/composer
```

### Installing Node.js and Yarn

```bash
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt install nodejs -y
npm install -g yarn
```

### Cloning the Repository

```bash
cd /
git clone <your-repo-url> Bid-Bison
```

### Installing PHP Dependencies (Production)

```bash
cd /Bid-Bison/server
composer install --no-dev --optimize-autoloader --ignore-platform-reqs
```

### Setting Console to Production Mode

The `yii` console file defaults to dev mode which tries to load dev-only modules. Fix it:

```bash
sed -i "s/define('YII_DEBUG', true)/define('YII_DEBUG', false)/" /Bid-Bison/server/yii
```

```bash
sed -i "s/define('YII_ENV', 'dev')/define('YII_ENV', 'prod')/" /Bid-Bison/server/yii
```

### Fixing JWT Library (Production)

```bash
sed -i '63s/.*public function jsonSerialize.*/    #[\\ReturnTypeWillChange]\n    public function jsonSerialize()/' /Bid-Bison/server/vendor/lcobucci/jwt/src/Claim/Basic.php
```

### Creating Production Config

```bash
nano /Bid-Bison/server/local-config/local.php
```

Paste the config with your production values. Same format as the local setup but with:
- Production database host (RDS endpoint)
- Production credentials
- `APP_URL` set to `https://members.bidbison.com`
- `APP_ENV_VALUE` set to `production`

**Important:** Every `define()` line must end with a semicolon (`;`).

Verify no syntax errors:

```bash
php -l /Bid-Bison/server/local-config/local.php
```

Secure the file:

```bash
sudo chown www-data:www-data /Bid-Bison/server/local-config/local.php
sudo chmod 640 /Bid-Bison/server/local-config/local.php
```

### Setting File Permissions

```bash
cd /Bid-Bison/server
mkdir -p runtime/logs web/assets
sudo chown -R www-data:www-data runtime web/assets
chmod -R 0775 runtime web/assets
```

### Running Database Migrations

```bash
cd /Bid-Bison/server
php yii migrate --interactive=0
```

### Building the Client

```bash
cd /Bid-Bison/client
yarn install --frozen-lockfile
VITE_API_URL=https://api.bidbison.com/api/v1/ VITE_PHOTO_URL=https://api.bidbison.com VITE_APP_ENV=PRODUCTION yarn build
```

If the server runs out of memory during build, add swap space first:

```bash
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
```

Or build locally on your Mac and copy the `dist` folder to the server:

```bash
scp -r client/dist/ root@<server-ip>:/Bid-Bison/client/dist/
```

### Configuring Nginx for API

```bash
sudo nano /etc/nginx/sites-available/api.bidbison.com
```

Paste:

```nginx
server {
    listen 80;
    server_name api.bidbison.com;
    root /Bid-Bison/server/web;
    index index.php;

    client_max_body_size 50M;

    location / {
        try_files $uri $uri/ /index.php?$query_string;
    }

    location ~ \.php$ {
        fastcgi_pass unix:/run/php/php8.2-fpm.sock;
        fastcgi_index index.php;
        fastcgi_param SCRIPT_FILENAME $document_root$fastcgi_script_name;
        include fastcgi_params;
        fastcgi_read_timeout 300;
    }

    location ~ /\.(ht|git) {
        deny all;
    }
}
```

### Configuring Nginx for Client

```bash
sudo nano /etc/nginx/sites-available/members.bidbison.com
```

Paste:

```nginx
server {
    listen 80;
    server_name members.bidbison.com;
    root /Bid-Bison/client/dist;
    index index.html;

    location / {
        try_files $uri $uri/ /index.html;
        add_header Cache-Control "no-cache";
    }

    location ~* \.(js|css|png|jpg|jpeg|gif|ico|svg|woff|woff2|ttf|eot)$ {
        expires 1y;
        add_header Cache-Control "public, immutable";
    }
}
```

### Enabling Nginx Sites

```bash
sudo ln -s /etc/nginx/sites-available/api.bidbison.com /etc/nginx/sites-enabled/
sudo ln -s /etc/nginx/sites-available/members.bidbison.com /etc/nginx/sites-enabled/
sudo rm -f /etc/nginx/sites-enabled/default
sudo nginx -t && sudo systemctl restart nginx
```

### Pointing DNS

In your domain registrar (or Route 53), add A records:

| Domain | Type | Value |
|--------|------|-------|
| api.bidbison.com | A | Your EC2 public IP |
| members.bidbison.com | A | Your EC2 public IP |

Wait for DNS to propagate (can take a few minutes to a few hours).

### Installing SSL Certificates

```bash
sudo apt install certbot python3-certbot-nginx -y
sudo certbot --nginx -d api.bidbison.com -d members.bidbison.com
```

Certbot will automatically renew certificates before they expire.

### Setting Up Cron Jobs

```bash
sudo crontab -u www-data -e
```

Add this line:

```
* * * * * cd /Bid-Bison/server && php yii schedule/run --scheduleFile=@console/config/schedule.php >> /var/log/bidbison-cron.log 2>&1
```

This runs every minute and handles:
- User database migrations (for new signups)
- Report syncing
- Advertising data sync
- Day-parting logs
- Campaign rule execution

### Starting and Enabling Services

```bash
sudo systemctl enable php8.2-fpm nginx
sudo systemctl restart php8.2-fpm nginx
```

These services will auto-start on server reboot.

---

## How It All Works

### Request Flow

```
User visits members.bidbison.com
  -> Nginx serves static files from /Bid-Bison/client/dist
  -> React app makes API calls to api.bidbison.com
  -> Nginx passes PHP requests to PHP-FPM
  -> Yii2 handles the request, talks to RDS
  -> Returns JSON to the client
```

### Signup Flow

1. User submits signup form
2. API creates user record in main database
3. API creates a new database on RDS for this user
4. API sends verification email with 6-digit OTP
5. User enters OTP to verify email
6. Cron job (every minute) runs user migrations to create tables in the new database
7. User can now log in and use the app

### What Runs in Production

| Component | How it runs |
|-----------|-------------|
| PHP API | php8.2-fpm (managed by systemd) |
| Client | Static files served by Nginx |
| Nginx | Reverse proxy + static serving (managed by systemd) |
| Database | AWS RDS (external service) |
| Cron jobs | System crontab, runs every minute |
| SSL | Certbot with auto-renewal |

### Key Cron Jobs

| Frequency | Task |
|-----------|------|
| Every minute | User database migrations |
| Every 30 minutes | Update pending report counts |
| Hourly | Day-parting logs |
| Every 2-3 hours | Process SP-API reports |
| Every 2-3 hours | Process advertising reports |
| Daily | Campaign exports |
| Daily | Create report logs |

---

## Deploying Updates

After pushing changes to GitHub from your local machine, SSH into the server:

```bash
ssh root@<your-server-ip>
```

### Backend Only Changes

```bash
cd /Bid-Bison
git pull
cd server
composer install --no-dev --optimize-autoloader --ignore-platform-reqs
php yii migrate --interactive=0
sudo systemctl restart php8.2-fpm
```

### Frontend Only Changes

```bash
cd /Bid-Bison
git pull
cd client
yarn install --frozen-lockfile
VITE_API_URL=https://api.bidbison.com/api/v1/ VITE_PHOTO_URL=https://api.bidbison.com VITE_APP_ENV=PRODUCTION yarn build
```

No restart needed for frontend — Nginx serves the new static files immediately.

### Both Backend and Frontend Changes

```bash
cd /Bid-Bison
git pull

# Server
cd server
composer install --no-dev --optimize-autoloader --ignore-platform-reqs
php yii migrate --interactive=0
sudo systemctl restart php8.2-fpm

# Client
cd ../client
yarn install --frozen-lockfile
VITE_API_URL=https://api.bidbison.com/api/v1/ VITE_PHOTO_URL=https://api.bidbison.com VITE_APP_ENV=PRODUCTION yarn build
```

### Reminders After Deploying

- If you added new PHP packages, `composer install` will pick them up.
- If you added new npm packages, `yarn install` will pick them up.
- If you added new database migrations, `php yii migrate` will run them.
- If `vendor/lcobucci/jwt` gets overwritten by `composer install`, reapply the JWT fix:
  ```bash
  sed -i '63s/.*public function jsonSerialize.*/    #[\\ReturnTypeWillChange]\n    public function jsonSerialize()/' /Bid-Bison/server/vendor/lcobucci/jwt/src/Claim/Basic.php
  ```
- The `yii` file may get reset to dev mode after `git pull`. Check and fix if needed:
  ```bash
  sed -i "s/define('YII_DEBUG', true)/define('YII_DEBUG', false)/" /Bid-Bison/server/yii
  ```
  ```bash
  sed -i "s/define('YII_ENV', 'dev')/define('YII_ENV', 'prod')/" /Bid-Bison/server/yii
  ```

---

## Logs and Debugging

### Checking Service Status

```bash
sudo systemctl status php8.2-fpm
sudo systemctl status nginx
```

### Viewing Logs

```bash
# Cron job logs (scheduled tasks, user migrations, report syncing)
tail -f /var/log/bidbison-cron.log

# Nginx error log (502 errors, connection issues, config problems)
tail -f /var/log/nginx/error.log

# Nginx access log (all incoming requests with status codes)
tail -f /var/log/nginx/access.log

# PHP-FPM error log (PHP fatal errors, worker crashes)
tail -f /var/log/php8.2-fpm.log

# Yii2 application logs (app-level errors and warnings)
tail -f /Bid-Bison/server/runtime/logs/app.log
```

### Debugging Tips

```bash
# See the last 100 lines of a log
tail -n 100 /var/log/nginx/error.log

# Search for a specific error in logs
grep "500" /var/log/nginx/access.log
grep "Fatal" /Bid-Bison/server/runtime/logs/app.log

# See all requests returning errors (4xx and 5xx)
grep -E '" (4|5)[0-9]{2} ' /var/log/nginx/access.log

# Test Nginx config for syntax errors
sudo nginx -t

# Check disk space (logs can fill up disk)
df -h

# Check memory usage
free -m

# Check what's using CPU
top
```

---

## Common Commands

### Restarting Services

```bash
sudo systemctl restart php8.2-fpm
sudo systemctl restart nginx
```

### Running Migrations Manually

```bash
cd /Bid-Bison/server
php yii migrate --interactive=0
```

### Running User Migrations Manually

```bash
cd /Bid-Bison/server
php yii user-migration/run
```

### Rebuilding Client

```bash
cd /Bid-Bison/client
VITE_API_URL=https://api.bidbison.com/api/v1/ VITE_PHOTO_URL=https://api.bidbison.com VITE_APP_ENV=PRODUCTION yarn build
```

---

## Important Notes

- The `.env` file is only used by Docker. Without Docker, the app reads from `server/local-config/local.php`.
- `local.php` is gitignored. You must create it manually on each environment.
- The `yii` console file must be set to `prod` mode on the server, otherwise it tries to load dev-only modules (gii, debug) that are not installed.
- The `lcobucci/jwt` library needs a manual fix for PHP 8.2 compatibility (adding `#[\ReturnTypeWillChange]` attribute).
- The client build bakes in the API URL at build time. If you change the API URL, you must rebuild the client.
