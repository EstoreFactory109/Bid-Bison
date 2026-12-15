# ── Stage 1: Build ─────────────────────────────────────────────────────────────
FROM node:20-alpine AS build

# Enable corepack so pnpm is available at the exact version declared in
# package.json ("packageManager": "pnpm@10.10.0") without a global npm install.
# --no-install prevents corepack from attempting a network fetch of Node itself.
RUN corepack enable && corepack prepare pnpm@10.10.0 --activate

WORKDIR /app

# Copy manifest + lockfile FIRST so Docker layer-caches the install step.
# pnpm install only re-runs when these two files change.
COPY package.json pnpm-lock.yaml ./

RUN pnpm install --frozen-lockfile

# Copy the rest of the source
COPY . .

# ── Build-time env vars ────────────────────────────────────────────────────────
# ARG declares the variable for `docker build --build-arg`.
# ENV promotes it so Vite (which reads process.env at build time) can see it.
ARG VITE_API_URL
ARG VITE_PHOTO_URL
ARG VITE_APP_URL=https://members.bidbison.com
ARG VITE_APP_ENV=PRODUCTION
# eStore Factory common login: its site and its API. Empty = Bid Bison's own sign-in, as before.
ARG VITE_ESF_URL=
ARG VITE_ESF_API_URL=

ENV VITE_API_URL=$VITE_API_URL \
    VITE_PHOTO_URL=$VITE_PHOTO_URL \
    VITE_APP_URL=$VITE_APP_URL \
    VITE_APP_ENV=$VITE_APP_ENV \
    VITE_ESF_URL=$VITE_ESF_URL \
    VITE_ESF_API_URL=$VITE_ESF_API_URL \
    NODE_ENV=production \
    BASELINE_BROWSER_MAPPING_IGNORE_OLD_DATA=true \
    BROWSERSLIST_IGNORE_OLD_DATA=true

RUN pnpm build

# ── Stage 2: Serve ─────────────────────────────────────────────────────────────
FROM nginx:1.27-alpine

# Copy compiled assets from build stage
COPY --from=build /app/dist /usr/share/nginx/html

# SPA routing + caching config
COPY nginx.conf /etc/nginx/conf.d/default.conf

EXPOSE 80

CMD ["nginx", "-g", "daemon off;"]
