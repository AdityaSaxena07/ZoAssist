# ─── Multi-stage Production Dockerfile for ZoAssist Backend ───
FROM node:22-alpine AS builder

WORKDIR /app

# Copy root and workspace package files
COPY package*.json ./
COPY tsconfig.base.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY packages/shared/tsconfig*.json ./packages/shared/
COPY apps/backend/package*.json ./apps/backend/
COPY apps/backend/tsconfig*.json ./apps/backend/

# Install dependencies
RUN npm ci

# Copy source trees
COPY packages/shared ./packages/shared
COPY apps/backend ./apps/backend

# Build shared library and backend server
RUN npm run build --workspace=packages/shared
RUN npm run build --workspace=apps/backend

# ─── Production Runner ───
FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=4000

# Security: Create non-root user
RUN addgroup -S zoassist && adduser -S zoassist -G zoassist

# Copy built artifacts and production dependencies
COPY package*.json ./
COPY packages/shared/package*.json ./packages/shared/
COPY packages/shared/dist ./packages/shared/dist
COPY apps/backend/package*.json ./apps/backend/
COPY apps/backend/dist ./apps/backend/dist
COPY apps/backend/src/admin ./apps/backend/dist/admin

# Install production-only dependencies
RUN npm ci --omit=dev --workspace=apps/backend --workspace=packages/shared

# Switch to unprivileged user
USER zoassist

EXPOSE 4000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget --no-verbose --tries=1 --spider http://localhost:4000/v1/health || exit 1

CMD ["node", "apps/backend/dist/index.js"]
