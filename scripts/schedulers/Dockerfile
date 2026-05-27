FROM python:3.10-slim
 
WORKDIR /app
 
RUN apt-get update && apt-get install -y --no-install-recommends \
    gcc \
    supervisor \
    && rm -rf /var/lib/apt/lists/*
 
COPY requirements.txt ./
 
RUN pip install --no-cache-dir -r requirements.txt
 
COPY . .
 
RUN mkdir -p logs
 
CMD ["supervisord", "-c", "supervisord.conf", "-n"]