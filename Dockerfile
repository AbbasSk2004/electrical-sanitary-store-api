# syntax=docker/dockerfile:1

# ============================================================================
#  NestJS API — production image
# ----------------------------------------------------------------------------
#  Build:   docker build -t store-api ./backend
#  Run:     docker run --rm -p 3001:3001 --env-file backend/.env store-api
#
#  The image carries **no configuration**. Every value the API needs
#  (DATABASE_URL, JWT_SECRET, CORS_ORIGINS, ADMIN_USERNAME, ADMIN_PASSWORD,
#  the Cloudinary credentials, PORT) is supplied at runtime by the platform.
#  Nothing here is a default credential, and no `.env` file is copied in — a
#  misconfigured deployment must fail loudly at boot (see
#  `src/config/env.validation.ts`) instead of quietly running with a fallback.
# ============================================================================

# ── Stage 1: build ──────────────────────────────────────────────────────────
#  `node:22-slim` rather than Alpine: `bcrypt` ships prebuilt glibc binaries, so
#  the slim image avoids a compiler toolchain in the build path.
FROM node:22-slim AS build
WORKDIR /app

# Dependency layer first, so a source-only change does not reinstall the tree.
COPY package.json package-lock.json ./
RUN npm ci

# Prisma's client is generated into node_modules, so it must exist before the
# TypeScript build (the client's types are part of the compilation).
#
# `generate.config.ts` is schema-only: the default `prisma.config.ts` resolves
# DATABASE_URL eagerly, and an image build must not require a connection string.
COPY prisma ./prisma
RUN npx prisma generate --config prisma/generate.config.ts

COPY . .
RUN npm run build

# Dev dependencies have done their job. Keeping the generated Prisma client
# alive across the prune is verified rather than assumed.
RUN npm prune --omit=dev && npm cache clean --force
RUN node -e "const { PrismaClient } = require('@prisma/client'); if (typeof PrismaClient !== 'function') { throw new Error('Prisma client is missing from the production dependency tree'); }"

# ── Stage 2: runtime ────────────────────────────────────────────────────────
FROM node:22-slim AS runtime

ENV NODE_ENV=production

WORKDIR /app

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json

# The process never needs to write to the filesystem, so it never runs as root.
USER node

# Documentation only — the port actually bound comes from `PORT`.
EXPOSE 3001

# `dist/main` binds to `HOST` (0.0.0.0 by default) and `PORT`, both read from the
# environment at runtime.
CMD ["node", "dist/main"]
