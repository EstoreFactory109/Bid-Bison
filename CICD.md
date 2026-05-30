# Bid-Bison — CI/CD & Deployment Guide

## Architecture Overview

| Component | Technology | Hosting | Registry |
|-----------|-----------|---------|----------|
| Frontend (client) | React + Vite | EC2 Docker | ECR |
| Backend API | Node.js 20 | EC2 Docker | ECR |
| Schedulers | Python + Supervisord | EC2 Docker | ECR |
| Redis (BullMQ) | Redis 7 Alpine | EC2 Docker | Docker Hub |
| 6 Lambda Functions | Python 3.12 | AWS Lambda | ECR |
| Database | MySQL 8 | AWS RDS (us-east-1) | — |

**Domains:**
- `members.bidbison.com` → EC2 → Docker client container (port 3001)
- `api.bidbison.com` → EC2 → Docker backend container (port 3000)

**AWS Region:** `us-east-1`
**ECR Account:** `698869861001`
**ECR Base URL:** `698869861001.dkr.ecr.us-east-1.amazonaws.com`

---

## Infrastructure

### EC2 Server
- **IP:** `ip-172-31-47-143` (us-east-1)
- **User:** `ubuntu`
- **Host-level Nginx:** Handles SSL termination for both domains
- **Port 80/443:** Opened via UFW + AWS Security Group

### RDS Database
- **Endpoint:** `bidbision-east-1.chzaxenagujf.us-east-1.rds.amazonaws.com`
- **Port:** 3306
- **User:** `esfppctool`
- **Master DB:** `esf`
- **Security group:** Must allow 3306 from `0.0.0.0/0`

### Redis
- **Container:** `redis` (local Docker on EC2)
- **Network:** `bidbison` (Docker user-defined bridge)
- **Port:** 6379 (internal only)

### Lambda Functions (ECR Images)
| Function | ECR Repo | Purpose |
|----------|----------|---------|
| `report_download_adv` | `698869861001.dkr.ecr.us-east-1.amazonaws.com/report_download_adv` | Download ADV reports |
| `report_download_sp` | `698869861001.dkr.ecr.us-east-1.amazonaws.com/report_download_sp` | Download SP-API reports |
| `report_request` | `698869861001.dkr.ecr.us-east-1.amazonaws.com/report_request` | Create report requests |
| `report_download_adv_day_parting` | `698869861001.dkr.ecr.us-east-1.amazonaws.com/report_download_adv_day_parting` | Day-parting ADV reports |
| `process_adv_users` | `698869861001.dkr.ecr.us-east-1.amazonaws.com/process_adv_users` | Process ADV users |
| `process_adv_logs` | `698869861001.dkr.ecr.us-east-1.amazonaws.com/process_adv_logs` | Process ADV logs |

---

## Environment Files

### EC2 Server: `~/global.env`
This file is mounted into all EC2 containers at runtime.

```env
# Database
DB_HOST=bidbision-east-1.chzaxenagujf.us-east-1.rds.amazonaws.com
DB_PORT=3306
DB_USER=esfppctool
DB_PASSWORD=<password>
DB_NAME=esf

# Redis
REDIS_HOST=redis
REDIS_PORT=6379
REDIS_PASSWORD=
REDIS_TLS=false

# AWS (for schedulers to invoke Lambda)
AWS_ACCESS_KEY=<key>
AWS_SECRET_KEY=<secret>
REGION_NAME=us-east-1

# Email
SMTP_HOST=email-smtp.us-west-2.amazonaws.com
SMTP_PORT=587

# JWT
JWT_SECRET=<secret>

# Amazon LWA (Login with Amazon)
LWA_CLIENT_ID=<id>
LWA_CLIENT_SECRET=<secret>
LWA_RETURN_URL=https://api.bidbison.com/lwa/callback

# Amazon Advertising API
ADVERTISING_CLIENT_ID=amzn1.application-oa2-client.cd1d81266e80444e97c6ae8795345d93
ADVERTISING_CLIENT_SECRET=<secret>
ADVERTISING_RETURN_URL=https://api.bidbison.com/ads/callback
```

### Lambda Environment Variables
Set per-function in AWS Lambda console. Same for all 6 functions:
```
host     = bidbision-east-1.chzaxenagujf.us-east-1.rds.amazonaws.com
user     = esfppctool
password = <password>
database = esf
port     = 3306
```

### Client Build Args (baked into image at build time)
```
VITE_API_URL=https://api.bidbison.com/api/v1/
VITE_PHOTO_URL=https://api.bidbison.com
```

---

## EC2 Setup (First Time)

### 1. Install Dependencies
```bash
# Install Docker
sudo apt update && sudo apt install -y docker.io awscli

# Add ubuntu to docker group
sudo usermod -aG docker ubuntu

# Install nginx + certbot
sudo apt install -y nginx certbot python3-certbot-nginx
```

### 2. Configure Host Nginx + SSL
```bash
# Get SSL certificates
sudo certbot --nginx -d members.bidbison.com -d api.bidbison.com

# Nginx config: /etc/nginx/sites-available/bidbison
# members.bidbison.com → proxy to localhost:3001
# api.bidbison.com → proxy to localhost:3000
```

### 3. Configure UFW Firewall
```bash
sudo ufw allow 22/tcp
sudo ufw allow 80/tcp
sudo ufw allow 443/tcp
sudo ufw enable
```

### 4. Create Docker Network
```bash
sudo docker network create bidbison
```

### 5. Start Redis
```bash
sudo docker run -d \
  --name redis \
  --network bidbison \
  --restart unless-stopped \
  redis:7-alpine
```

### 6. Create global.env
```bash
nano ~/global.env
# Fill in all values from the template above
```

---

## Deployment Workflow

### Prerequisites (Local Machine)
```powershell
# Authenticate with ECR (run once per session)
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin 698869861001.dkr.ecr.us-east-1.amazonaws.com
```

---

### Deploy: Client (Frontend)

**Build & Push (local PowerShell):**
```powershell
cd "D:\eStore factory\Bid-Bison\client"

$tag = "698869861001.dkr.ecr.us-east-1.amazonaws.com/client:latest"
docker buildx build --no-cache --platform linux/amd64 --provenance=false `
  --build-arg VITE_API_URL=https://api.bidbison.com/api/v1/ `
  --build-arg VITE_PHOTO_URL=https://api.bidbison.com `
  -t $tag .
docker push $tag
Write-Host "Client pushed"
```

**Deploy on Server (SSH):**
```bash
aws ecr get-login-password --region us-east-1 | sudo docker login --username AWS --password-stdin 698869861001.dkr.ecr.us-east-1.amazonaws.com
sudo docker pull 698869861001.dkr.ecr.us-east-1.amazonaws.com/client:latest
sudo docker stop client && sudo docker rm client
sudo docker run -d \
  --name client \
  -p 3001:80 \
  --restart unless-stopped \
  698869861001.dkr.ecr.us-east-1.amazonaws.com/client:latest
```

---

### Deploy: Backend (Node.js API)

**Build & Push (local PowerShell):**
```powershell
cd "D:\eStore factory\Bid-Bison\backend"

$tag = "698869861001.dkr.ecr.us-east-1.amazonaws.com/backend:latest"
docker buildx build --no-cache --platform linux/amd64 --provenance=false -t $tag .
docker push $tag
Write-Host "Backend pushed"
```

**Deploy on Server (SSH):**
```bash
aws ecr get-login-password --region us-east-1 | sudo docker login --username AWS --password-stdin 698869861001.dkr.ecr.us-east-1.amazonaws.com
sudo docker pull 698869861001.dkr.ecr.us-east-1.amazonaws.com/backend:latest
sudo docker stop backend && sudo docker rm backend
sudo docker run -d \
  --name backend \
  --network bidbison \
  --env-file ~/global.env \
  -p 3000:3000 \
  --restart unless-stopped \
  698869861001.dkr.ecr.us-east-1.amazonaws.com/backend:latest
```

---

### Deploy: Schedulers (Python)

**Build & Push (local PowerShell):**
```powershell
cd "D:\eStore factory\Bid-Bison\scripts\schedulers"

$tag = "698869861001.dkr.ecr.us-east-1.amazonaws.com/schedulers:latest"
docker buildx build --no-cache --platform linux/amd64 --provenance=false -t $tag .
docker push $tag
Write-Host "Schedulers pushed"
```

**Deploy on Server (SSH):**
```bash
aws ecr get-login-password --region us-east-1 | sudo docker login --username AWS --password-stdin 698869861001.dkr.ecr.us-east-1.amazonaws.com
sudo docker pull 698869861001.dkr.ecr.us-east-1.amazonaws.com/schedulers:latest
sudo docker stop schedulers && sudo docker rm schedulers
sudo docker run -d \
  --name schedulers \
  --env-file ~/global.env \
  --restart unless-stopped \
  698869861001.dkr.ecr.us-east-1.amazonaws.com/schedulers:latest
```

---

### Deploy: Lambda Functions

Build context is `scripts/report download/` for all 4 report lambdas.
Build context is the individual function directory for `process_adv_users` and `process_adv_logs`.

**Deploy all 4 report download Lambdas (local PowerShell):**
```powershell
cd "D:\eStore factory\Bid-Bison\scripts\report download"

foreach ($fn in @("report_download_adv", "report_download_sp", "report_request", "report_download_adv_day_parting")) {
    $tag = "698869861001.dkr.ecr.us-east-1.amazonaws.com/${fn}:latest"
    docker buildx build --no-cache --platform linux/amd64 --provenance=false -t $tag -f "${fn}/Dockerfile" .
    docker push $tag
    aws lambda update-function-code --function-name $fn --region us-east-1 --image-uri $tag | Out-Null
    Write-Host "Deployed: $fn"
}
```

**Deploy process_adv_logs (local PowerShell):**
```powershell
cd "D:\eStore factory\Bid-Bison\scripts\New flow\process_adv_logs"

$tag = "698869861001.dkr.ecr.us-east-1.amazonaws.com/process_adv_logs:latest"
docker buildx build --no-cache --platform linux/amd64 --provenance=false -t $tag .
docker push $tag
aws lambda update-function-code --function-name process_adv_logs --region us-east-1 --image-uri $tag
Write-Host "Deployed: process_adv_logs"
```

**Deploy process_adv_users (local PowerShell):**
```powershell
cd "D:\eStore factory\Bid-Bison\scripts\New flow\process_adv_users"

$tag = "698869861001.dkr.ecr.us-east-1.amazonaws.com/process_adv_users:latest"
docker buildx build --no-cache --platform linux/amd64 --provenance=false -t $tag .
docker push $tag
aws lambda update-function-code --function-name process_adv_users --region us-east-1 --image-uri $tag
Write-Host "Deployed: process_adv_users"
```

---

### Update Lambda Environment Variables (when DB host changes)

```powershell
$NEW_HOST = "bidbision-east-1.chzaxenagujf.us-east-1.rds.amazonaws.com"
$REGION = "us-east-1"
$functions = @("report_download_adv","report_download_sp","report_request","report_download_adv_day_parting","process_adv_users","process_adv_logs")

foreach ($fn in $functions) {
    $config = aws lambda get-function-configuration --function-name $fn --region $REGION --output json | ConvertFrom-Json
    $vars = $config.Environment.Variables
    $vars.host = $NEW_HOST
    $varStr = ($vars.PSObject.Properties | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ","
    aws lambda update-function-configuration --function-name $fn --region $REGION --environment "Variables={$varStr}" | Out-Null
    Write-Host "Updated env: $fn"
}
```

---

## Full Deploy (All Components)

Use this when deploying from scratch or after major changes.

### Step 1: Push all images (local PowerShell)
```powershell
# Auth with ECR
aws ecr get-login-password --region us-east-1 | docker login --username AWS --password-stdin 698869861001.dkr.ecr.us-east-1.amazonaws.com

# Client
cd "D:\eStore factory\Bid-Bison\client"
docker buildx build --no-cache --platform linux/amd64 --provenance=false --build-arg VITE_API_URL=https://api.bidbison.com/api/v1/ --build-arg VITE_PHOTO_URL=https://api.bidbison.com -t 698869861001.dkr.ecr.us-east-1.amazonaws.com/client:latest .
docker push 698869861001.dkr.ecr.us-east-1.amazonaws.com/client:latest

# Backend
cd "D:\eStore factory\Bid-Bison\backend"
docker buildx build --no-cache --platform linux/amd64 --provenance=false -t 698869861001.dkr.ecr.us-east-1.amazonaws.com/backend:latest .
docker push 698869861001.dkr.ecr.us-east-1.amazonaws.com/backend:latest

# Schedulers
cd "D:\eStore factory\Bid-Bison\scripts\schedulers"
docker buildx build --no-cache --platform linux/amd64 --provenance=false -t 698869861001.dkr.ecr.us-east-1.amazonaws.com/schedulers:latest .
docker push 698869861001.dkr.ecr.us-east-1.amazonaws.com/schedulers:latest

# Report download Lambdas
cd "D:\eStore factory\Bid-Bison\scripts\report download"
foreach ($fn in @("report_download_adv","report_download_sp","report_request","report_download_adv_day_parting")) {
    $tag = "698869861001.dkr.ecr.us-east-1.amazonaws.com/${fn}:latest"
    docker buildx build --no-cache --platform linux/amd64 --provenance=false -t $tag -f "${fn}/Dockerfile" .
    docker push $tag
    aws lambda update-function-code --function-name $fn --region us-east-1 --image-uri $tag | Out-Null
    Write-Host "Lambda deployed: $fn"
}

# New flow Lambdas
foreach ($fn in @("process_adv_logs", "process_adv_users")) {
    cd "D:\eStore factory\Bid-Bison\scripts\New flow\$fn"
    $tag = "698869861001.dkr.ecr.us-east-1.amazonaws.com/${fn}:latest"
    docker buildx build --no-cache --platform linux/amd64 --provenance=false -t $tag .
    docker push $tag
    aws lambda update-function-code --function-name $fn --region us-east-1 --image-uri $tag | Out-Null
    Write-Host "Lambda deployed: $fn"
}
```

### Step 2: Deploy containers on server (SSH)
```bash
# ECR login
aws ecr get-login-password --region us-east-1 | sudo docker login --username AWS --password-stdin 698869861001.dkr.ecr.us-east-1.amazonaws.com

# Pull all images
sudo docker pull 698869861001.dkr.ecr.us-east-1.amazonaws.com/client:latest
sudo docker pull 698869861001.dkr.ecr.us-east-1.amazonaws.com/backend:latest
sudo docker pull 698869861001.dkr.ecr.us-east-1.amazonaws.com/schedulers:latest

# Stop + remove existing
sudo docker stop client backend schedulers redis 2>/dev/null
sudo docker rm client backend schedulers redis 2>/dev/null

# Ensure network exists
sudo docker network create bidbison 2>/dev/null || true

# Start Redis
sudo docker run -d --name redis --network bidbison --restart unless-stopped redis:7-alpine

# Start backend
sudo docker run -d --name backend --network bidbison --env-file ~/global.env -p 3000:3000 --restart unless-stopped 698869861001.dkr.ecr.us-east-1.amazonaws.com/backend:latest

# Start client
sudo docker run -d --name client -p 3001:80 --restart unless-stopped 698869861001.dkr.ecr.us-east-1.amazonaws.com/client:latest

# Start schedulers
sudo docker run -d --name schedulers --env-file ~/global.env --restart unless-stopped 698869861001.dkr.ecr.us-east-1.amazonaws.com/schedulers:latest
```

---

## Monitoring & Logs

### EC2 Container Logs
```bash
# Backend
sudo docker logs backend --tail 50

# Schedulers (supervisord)
sudo docker logs schedulers --tail 50

# ADV scheduler output
sudo docker exec schedulers tail -f /app/logs/adv_scheduler_stdout.log

# SP scheduler output
sudo docker exec schedulers tail -f /app/logs/sp_scheduler_stdout.log
```

### Lambda CloudWatch Logs (local PowerShell)
```powershell
# Live tail
aws logs tail /aws/lambda/report_download_adv --region us-east-1 --follow

# Filter errors
aws logs filter-log-events --log-group-name /aws/lambda/report_download_adv --region us-east-1 --filter-pattern "ERROR" --limit 10 --query 'events[*].message' --output text
```

### Database Health
```bash
# Test connection from server
mysql -h bidbision-east-1.chzaxenagujf.us-east-1.rds.amazonaws.com -u esfppctool -p<password> -e "SELECT 1;"

# Check pending events (replace db_name with tenant DB)
mysql -h bidbision-east-1... -u esfppctool -p<password> -e "
  SELECT event_name, event_status, COUNT(*), retry_count
  FROM <tenant_db>.system_event_processes
  GROUP BY event_name, event_status, retry_count
  ORDER BY event_status, event_name;"
```

---

## Database Operations

### Reset a Tenant User (stuck events)
```sql
-- Reset all stuck/failed events in a tenant DB
UPDATE <tenant_db>.system_event_processes
SET retry_count = 0, event_status = 'PENDING', status = 1, updated_at = UNIX_TIMESTAMP()
WHERE event_status IN ('FAILED', 'IN_PROGRESS')
  AND retry_count >= 3;
```

### Add a New User
New users are registered through the frontend (`members.bidbison.com/register`).
The backend creates a new tenant DB automatically via the event-seeder service.

### Full Database Reset (with backup)
```sql
-- Step 1: Generate DROP statements for all tenant DBs
SELECT CONCAT('DROP DATABASE IF EXISTS `', db_name, '`;')
FROM esf.users
WHERE db_name IS NOT NULL AND db_name != '';

-- Step 2: Run the generated DROP statements

-- Step 3: Truncate user data tables
USE esf;
SET FOREIGN_KEY_CHECKS = 0;
TRUNCATE TABLE users;
TRUNCATE TABLE agency_seller_mapping;
TRUNCATE TABLE ams_testing_data;
TRUNCATE TABLE checkout_sessions;
TRUNCATE TABLE system_events_log;
TRUNCATE TABLE user_timezone;
TRUNCATE TABLE rds_credentials;
TRUNCATE TABLE server_credentials;
TRUNCATE TABLE admin_scheduler;
SET FOREIGN_KEY_CHECKS = 1;
```

---

## Security Notes

> ⚠️ **Rotate these before production use:**
> - AWS Access Key `AKIA2FN7DZKE42OTKZN6` — in git history (scheduler .env)
> - AWS SMTP Key `AKIA2FN7DZKE3HMGADQK` — in git history
> - `JWT_SECRET` — must be changed from placeholder

> ⚠️ **Never commit:**
> - `~/global.env` on the EC2 server
> - Any `.env` files with real credentials
> - AWS keys or secrets

---

## Quick Reference

| Action | Where to run |
|--------|-------------|
| Build & push images | Local PowerShell |
| Pull & restart containers | SSH to EC2 |
| Deploy Lambda | Local PowerShell (`aws lambda update-function-code`) |
| Check logs | SSH (containers) or local PowerShell (CloudWatch) |
| Update Lambda env vars | Local PowerShell (`aws lambda update-function-configuration`) |
| Update global.env | SSH (`nano ~/global.env` then restart containers) |
