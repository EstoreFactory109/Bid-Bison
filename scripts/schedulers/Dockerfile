FROM python:3.10-slim

WORKDIR /app

# Build tools needed for packages with C extensions (pycryptodome, etc.)
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    && rm -rf /var/lib/apt/lists/*

# Layer-cache: only re-install when requirements change
COPY requirements.txt ./
RUN pip install --no-cache-dir -r requirements.txt

# Copy scheduler source
COPY . .

# supervisord writes logs here — must exist before it starts
RUN mkdir -p logs

# supervisord -n = nodaemon (foreground) so Docker doesn't think container exited.
# Env vars (DB_HOST, DB_USER, DB_PASSWORD, DB_NAME, DB_PORT,
# AWS_ACCESS_KEY, AWS_SECRET_KEY, REGION_NAME) are injected at runtime
# via docker-compose env_file — they are NOT baked into the image.
CMD ["supervisord", "-c", "supervisord.conf", "-n"]
