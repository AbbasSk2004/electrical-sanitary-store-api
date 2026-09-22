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

# ── Stage 1: runtime dependencies ───────────────────────────────────────────
#  Installed with `--omit=dev --omit=peer`, from a manifest whose
#  `devDependencies` have been dropped. Both parts are load-bearing.
#
#  `@prisma/client` lists the `prisma` CLI and `typescript` as *optional peer*
#  dependencies. While the root keeps those as devDependencies, npm resolves
#  them as ordinary production nodes, so `--omit=dev` — and with it
#  `npm prune --omit=dev` and a plain `npm ci --omit=dev` — ships the whole
#  Prisma CLI: Prisma Studio (`@prisma/studio-core`, react-dom, elkjs, d3),
#  `@prisma/dev`, `@electric-sql/pglite`, `effect`, the schema-engine binaries
#  in `@prisma/engines` and `typescript`. The API imports none of it.
#
#  Removing `devDependencies` first makes npm reclassify exactly that set as
#  what it then is — an optional peer of a production package — and
#  `--omit=peer` leaves it uninstalled.
#
#  Measured against the npm that ships with node:22-slim (10.9.8), on a pristine
#  lockfile:
#    npm ci --omit=dev                  → 296 packages / 361 MB  (current)
#    npm ci --omit=dev --omit=peer      → 293 packages / 354 MB  (not enough)
#    the two steps above                → 166 packages / 124 MB  (intended)
#  Every version still comes from the committed lockfile (`ci`, not `install`)
#  and there is no hardcoded delete-list, so a Prisma upgrade cannot rot this.
#  The assertion in stage 3 fails the build if it ever stops holding — which is
#  how the npm 11-only variant of this fix was caught before it shipped.
#
#  `node:22-slim` rather than Alpine: `bcrypt` ships prebuilt glibc binaries, so
#  the slim image avoids a compiler toolchain in the build path.
FROM node:22-slim AS deps
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm pkg delete devDependencies \
 && npm ci --omit=dev --omit=peer --no-audit --no-fund \
 && npm cache clean --force

# ── Stage 2: build ──────────────────────────────────────────────────────────
FROM node:22-slim AS build
WORKDIR /app

# `prisma generate` probes for a native engine and warns when it cannot find
# libssl, defaulting to "openssl-1.1.x". The client this project actually
# generates is JavaScript + WebAssembly — the driver adapter owns the connection
# — so nothing needs system OpenSSL at runtime, but the probe is noisy without
# it and this layer is discarded along with the rest of the build stage.
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists/*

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

# ── Stage 3: runtime ────────────────────────────────────────────────────────
FROM node:22-slim AS runtime

ENV NODE_ENV=production

WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
# The generated client is produced by the build stage but belongs inside the
# runtime node_modules, so it is grafted on rather than installed with it.
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/dist ./dist
COPY --from=build /app/package.json ./package.json

# The dependency tree and the generated client now come from different stages,
# and the interesting failure is a *missing* file rather than a wrong one. Both
# halves are verified here: the client loads, and the Prisma CLI that stage 1
# exists to exclude is genuinely absent.
RUN node -e "const fs = require('fs'); const { PrismaClient } = require('@prisma/client'); if (typeof PrismaClient !== 'function') { throw new Error('Prisma client is missing from the runtime dependency tree'); } if (fs.existsSync('node_modules/prisma')) { throw new Error('Prisma CLI leaked into the runtime dependency tree'); }"

# The process never needs to write to the filesystem, so it never runs as root.
USER node

# Documentation only — the port actually bound comes from `PORT`.
EXPOSE 3001

# `dist/main` binds to `HOST` (0.0.0.0 by default) and `PORT`, both read from the
# environment at runtime.
CMD ["node", "dist/main"]
