# BidBison - EC2 Docker Deployment Guide

This guide explains how to run BidBison on an Ubuntu EC2 instance using Docker Compose and the production images you pushed to Docker Hub.

## Assumptions

- You have access to the EC2 instance via SSH.
- Your EC2 instance is a fresh Ubuntu VM (nothing deployed yet).
- You already pushed BidBison images to Docker Hub under:
  - `DOCKERHUB_USERNAME/bidbison:client-latest` and `DOCKERHUB_USERNAME/bidbison:server-latest`
  - or `DOCKERHUB_USERNAME/bidbison:client-<IMAGE_TAG>` and `DOCKERHUB_USERNAME/bidbison:server-<IMAGE_TAG>`
- Your deployment directory will be created at:
  - `/opt/bidbison`

## Where Compose Loads Environment Variables

Production Compose starts the `server` container with:

- `env_file: .env`

So Compose loads environment variables from:

- `/opt/bidbison/.env`

## Step 0: Run EC2 bootstrap (install Docker + create `/opt/bidbison`)

On your local machine (in this repo), upload and run the bootstrap script on the VM.

### Option A: copy script + run

Replace `EC2_USER`, `EC2_HOST`, and `SSH_KEY_PATH` with your values:

```bash
scp -i SSH_KEY_PATH deploy/ec2-setup.sh EC2_USER@EC2_HOST:~/ec2-setup.sh
ssh -i SSH_KEY_PATH EC2_USER@EC2_HOST 'chmod +x ~/ec2-setup.sh && sudo ~/ec2-setup.sh'
```

This will:

- install Docker + Docker Compose plugin
- create `/opt/bidbison`
- create `/opt/bidbison/.env` with placeholders (you must edit it)
- create `/opt/bidbison/nginx` and `/opt/bidbison/caddy`

### Option B: clone this repo on the VM and run

If you prefer to run everything from the repo on the VM:

```bash
git clone YOUR_REPO_URL
cd YOUR_REPO_NAME
chmod +x deploy/ec2-setup.sh
sudo ./deploy/ec2-setup.sh
```

## Step 1: Copy production compose + proxy files to `/opt/bidbison`

You need these files on the VM because `docker-compose.prod.yml` references them:

- `docker-compose.prod.yml` -> `/opt/bidbison/docker-compose.prod.yml`
- `nginx/api.conf` -> `/opt/bidbison/nginx/api.conf`
- `caddy/Caddyfile` -> `/opt/bidbison/caddy/Caddyfile`

From your local machine, run:

```bash
scp -i SSH_KEY_PATH docker-compose.prod.yml EC2_USER@EC2_HOST:/opt/bidbison/docker-compose.prod.yml
scp -i SSH_KEY_PATH nginx/api.conf EC2_USER@EC2_HOST:/opt/bidbison/nginx/api.conf
scp -i SSH_KEY_PATH caddy/Caddyfile EC2_USER@EC2_HOST:/opt/bidbison/caddy/Caddyfile
```

## Step 2: SSH into EC2 and edit `/opt/bidbison/.env`

```bash
cd /opt/bidbison
```

Verify files exist:

```bash
ls -la
ls -la docker-compose.prod.yml
ls -la .env
ls -la nginx/api.conf
ls -la caddy/Caddyfile
```

## Step 3: Edit `/opt/bidbison/.env` (required values)

### A) Image selection vars (required)

Your production compose uses these to pick Docker Hub tags:

- `DOCKERHUB_USERNAME`
- `IMAGE_TAG`

Production compose pulls:

- `DOCKERHUB_USERNAME/bidbison:client-${IMAGE_TAG:-latest}`
- `DOCKERHUB_USERNAME/bidbison:server-${IMAGE_TAG:-latest}`

#### If you pushed only `client-latest` / `server-latest`

Set:

- `IMAGE_TAG=latest`

#### If you pushed SHA tags like `client-abc1234` / `server-abc1234`

Set:

- `IMAGE_TAG=abc1234`

### B) Variables required by the server runtime (must be set)

When the `server` container starts, `server/docker-entrypoint.sh` generates:

- `/var/www/server/local-config/local.php`

using environment variables from the `.env` file.

Set at least the following variables (placeholders from `ec2-setup.sh` are labeled `CHANGE_ME`):

#### Database

- `DB_HOST` (usually `db`)
- `DB_PORT` (usually `3306`)
- `DB_NAME` (usually `bidbison`)
- `DB_USERNAME` (usually `bidbison`)
- `DB_PASSWORD` (your DB user password)

- `MYSQL_ROOT_PASSWORD` (used by the `db` container in compose)

#### JWT

- `JWT_KEY`
- `JWT_ISSUER` (default `bidbison`)
- `JWT_AUDIENCE` (default `bidbison-client`)
- `JWT_ID` (default `bidbison-jwt-id`)

#### Email / SMTP (needed for signup/OTP/password reset flows)

- `EMAIL_USERNAME`
- `EMAIL_PASSWORD`
- `EMAIL_HOST` (usually `smtp.gmail.com`)
- `EMAIL_PORT` (usually `465`)
- `FROM_EMAIL`
- `CC_EMAIL`

#### App URLs + encryption

- `APP_URL` (used in email links/redirects)
- `PASSWORD_ENCRYPT_KEY`
- `PASSWORD_ENCRYPT_IV`

### C) Optional Amazon integration vars

Only needed if you connect Amazon SP-API / Amazon Ads API in the product.

- `LWA_CLIENT_ID`
- `LWA_CLIENT_SECRET`
- `LWA_ARN`
- `LWA_RETURN_URL`

- `AWS_ACCESS_KEY`
- `AWS_SECRET_KEY`
- `AWS_REGION` (default `us-east-1`)
- `AWS_IAM_ACCESS_KEY`
- `AWS_IAM_SECRET_KEY`

- `ADVERTISING_CLIENT_ID`
- `ADVERTISING_CLIENT_SECRET`
- `ADVERTISING_RETURN_URL`

### Recommended: keep the template structure

Your EC2 bootstrap already created `/opt/bidbison/.env`. Fill the `CHANGE_ME` placeholders and keep the rest unchanged.

## Step 4: Login to Docker Hub (only needed if images are private)

If your images are private, login on the VM:

```bash
docker login -u DOCKERHUB_USERNAME
```

Use a **Docker Hub Access Token** as the “password” if you’re using Google login.

## Step 5: Pull and start the production stack

From `/opt/bidbison`:

```bash
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d --remove-orphans
```

## Step 6: Check status

```bash
docker compose -f docker-compose.prod.yml ps
```

If you want logs:

```bash
docker compose -f docker-compose.prod.yml logs --tail=200 server
docker compose -f docker-compose.prod.yml logs --tail=200 db
docker compose -f docker-compose.prod.yml logs -f server
```

## Step 7: Quick sanity checks

1. Confirm containers are running: `docker compose -f docker-compose.prod.yml ps`
2. Confirm DB migrations ran: check `server` logs (look for `Running database migrations...`)
3. Confirm cron started: check `server` logs for cron start / PHP-FPM startup

## Common issues

### `client` image starts but `server` fails

- Usually env vars are missing/wrong in `/opt/bidbison/.env`
- Check `DB_*`, `MYSQL_ROOT_PASSWORD`, and `JWT_*` first

### `server` stuck waiting for DB

- Confirm `DB_USERNAME` + `DB_PASSWORD` match the compose DB user password
- Check `docker compose ... logs db`

## Notes on persistence

This compose uses named Docker volumes:

- `db_data` for MySQL data
- `server_runtime` and `server_assets` for app runtime/assets
- `caddy_data` and `caddy_config` for TLS/caddy state

So restarts should keep your data.

