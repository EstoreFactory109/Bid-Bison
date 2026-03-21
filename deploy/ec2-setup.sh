#!/bin/bash
set -euo pipefail

# ═══════════════════════════════════════════════════════════════
# BidBison EC2 Setup Script
# Run once on a fresh Ubuntu EC2 instance:
#   chmod +x ec2-setup.sh && sudo ./ec2-setup.sh
# ═══════════════════════════════════════════════════════════════

echo "=== BidBison EC2 Setup ==="

# ─── 1. Install Docker ───
if ! command -v docker &> /dev/null; then
    echo "Installing Docker..."
    apt-get update
    apt-get install -y ca-certificates curl gnupg
    install -m 0755 -d /etc/apt/keyrings
    curl -fsSL https://download.docker.com/linux/ubuntu/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg
    chmod a+r /etc/apt/keyrings/docker.gpg
    echo \
      "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/ubuntu \
      $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | \
      tee /etc/apt/sources.list.d/docker.list > /dev/null
    apt-get update
    apt-get install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
    systemctl enable docker
    systemctl start docker
    echo "Docker installed."
else
    echo "Docker already installed."
fi

# Add current user to docker group (for non-root usage)
DEPLOY_USER="${SUDO_USER:-ubuntu}"
usermod -aG docker "$DEPLOY_USER" 2>/dev/null || true

# ─── 2. Create application directory ───
APP_DIR="/opt/bidbison"
mkdir -p "$APP_DIR/nginx" "$APP_DIR/caddy"
echo "Created $APP_DIR"

# ─── 3. Create .env from template ───
if [ ! -f "$APP_DIR/.env" ]; then
    cat > "$APP_DIR/.env" << 'ENVEOF'
# ═══════════════════════════════════════════════════════════════
# BidBison Production Environment
# Fill in ALL values marked CHANGE_ME before starting
# ═══════════════════════════════════════════════════════════════

# Docker Hub
DOCKERHUB_USERNAME=CHANGE_ME

# Database
DB_HOST=db
DB_PORT=3306
DB_NAME=bidbison
DB_USERNAME=bidbison
DB_PASSWORD=CHANGE_ME
MYSQL_ROOT_PASSWORD=CHANGE_ME

# JWT
JWT_KEY=CHANGE_ME
JWT_ISSUER=bidbison
JWT_AUDIENCE=bidbison-client
JWT_ID=bidbison-jwt-id

# Email / SMTP
EMAIL_USERNAME=CHANGE_ME
EMAIL_PASSWORD=CHANGE_ME
EMAIL_HOST=smtp.gmail.com
EMAIL_PORT=465
FROM_EMAIL=CHANGE_ME
CC_EMAIL=CHANGE_ME

# App URLs
APP_URL=https://members.bidbison.com

# Encryption
PASSWORD_ENCRYPT_KEY=CHANGE_ME
PASSWORD_ENCRYPT_IV=CHANGE_ME

# Frontend (only used during build, not at runtime)
VITE_API_URL=https://api.bidbison.com/api/v1/
VITE_PHOTO_URL=https://api.bidbison.com
VITE_APP_ENV=PRODUCTION

# Amazon SP-API (optional)
LWA_APPLICATION_ID=
LWA_CLIENT_ID=
LWA_CLIENT_SECRET=
LWA_ARN=
LWA_RETURN_URL=
AWS_ACCESS_KEY=
AWS_SECRET_KEY=
AWS_REGION=us-east-1
AWS_IAM_ACCESS_KEY=
AWS_IAM_SECRET_KEY=

# Amazon Advertising (optional)
ADVERTISING_CLIENT_ID=
ADVERTISING_CLIENT_SECRET=
ADVERTISING_RETURN_URL=

# Misc
ADMIN_EMAIL=admin@bidbison.com
ENVEOF
    echo "Created $APP_DIR/.env — EDIT THIS FILE before starting."
else
    echo "$APP_DIR/.env already exists, skipping."
fi

# ─── 4. Set permissions ───
chown -R "$DEPLOY_USER":"$DEPLOY_USER" "$APP_DIR"

echo ""
echo "=== Setup Complete ==="
echo ""
echo "Next steps:"
echo "  1. Edit /opt/bidbison/.env with production values"
echo "  2. Set up GitHub Secrets (DOCKERHUB_USERNAME, DOCKERHUB_TOKEN, EC2_HOST, EC2_USER, EC2_SSH_KEY, VITE_API_URL, VITE_PHOTO_URL)"
echo "  3. Push to main branch or trigger deploy manually"
echo ""
echo "Or deploy manually:"
echo "  cd /opt/bidbison"
echo "  docker compose -f docker-compose.prod.yml up -d"
echo ""
