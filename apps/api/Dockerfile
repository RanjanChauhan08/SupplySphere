# syntax=docker/dockerfile:1.7
# One image for the API, the worker and one-off tasks (migrate, seed); only the command differs.
# Runs as the unprivileged 'node' user. Secrets arrive as NAME_FILE paths (Docker secrets) or env vars.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund --fetch-retries=8 --fetch-retry-mintimeout=5000 --fetch-timeout=180000

FROM deps AS build
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
RUN apk add --no-cache tini
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json ./
USER node
EXPOSE 4000
HEALTHCHECK --interval=15s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:4000/health || exit 1
# tini forwards SIGTERM so the graceful-shutdown handlers run.
ENTRYPOINT ["/sbin/tini", "--"]
CMD ["node", "dist/server.js"]
