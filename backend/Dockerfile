# ─── Build stage ──────────────────────────────────────────────────────────────
FROM node:20-alpine AS builder

# Pin pnpm to the exact version declared in package.json so behaviour is
# identical inside Docker and on developer machines.
RUN corepack enable && corepack prepare pnpm@10.10.0 --activate

WORKDIR /app

# Copy manifest + lockfile FIRST — Docker layer-caches the install step and
# only re-runs it when these two files actually change.
COPY package.json pnpm-lock.yaml ./

# Install ALL deps (devDeps like typescript/@types/* are required for tsc)
RUN pnpm install --frozen-lockfile

# Copy source after install so the layer above stays cached on code-only changes
COPY . .

RUN pnpm build

# ─── Production stage ─────────────────────────────────────────────────────────
FROM node:20-alpine AS production

RUN corepack enable && corepack prepare pnpm@10.10.0 --activate

WORKDIR /app

COPY package.json pnpm-lock.yaml ./

# --prod skips devDependencies (typescript, tsx, @types/*, drizzle-kit, etc.)
# Final image is ~150 MB instead of ~400 MB
RUN pnpm install --prod --frozen-lockfile

# Copy only the compiled JS output from the build stage — source never ships
COPY --from=builder /app/dist ./dist

# Lifecycle email templates are read from disk at send time (tsc does not copy
# non-TS files into dist), resolved relative to dist/ as ../email-templates.
COPY --from=builder /app/email-templates ./email-templates

# The eStore Factory logo every email carries as an inline image (mail.service.ts,
# resolved from dist/services as ../../assets/esf-logo.png).
COPY --from=builder /app/assets ./assets

EXPOSE 3000

# Healthcheck so Docker / Compose knows when the API is accepting requests
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=3 \
  CMD wget -qO- http://localhost:3000/health/liveness || exit 1

CMD ["node", "dist/server.js"]
