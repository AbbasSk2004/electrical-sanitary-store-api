import 'dotenv/config';

import { defineConfig, env } from 'prisma/config';
import { verifiedDatabaseUrl } from './src/prisma/database-url.util';

/**
 * Prisma CLI configuration (Prisma 7+).
 *
 * Since Prisma 7 the datasource URL no longer lives in `schema.prisma`. The CLI
 * reads it from here for `migrate` / `db` commands, and the application passes it
 * to a driver adapter at runtime (see `src/prisma/prisma.service.ts`).
 *
 * Keeping both in one place — this file and the adapter — means there is exactly
 * one environment variable (`DATABASE_URL`) that determines which database the
 * project touches, whether from a terminal or from the running API.
 */
export default defineConfig({
  schema: 'prisma/schema.prisma',
  datasource: {
    // `env()` fails loudly when the variable is absent, which is what we want
    // for the real connection string.
    url: verifiedDatabaseUrl(env('DATABASE_URL'), process.env.DATABASE_SSL_CA_FILE),
    // Optional: only needed when `migrate dev` runs against a user without
    // CREATE DATABASE rights. Read directly so an unset value is simply absent
    // rather than a fatal error.
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
  migrations: {
    path: 'prisma/migrations',
    seed: 'ts-node --transpile-only prisma/seed.ts',
  },
});
