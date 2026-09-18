import { defineConfig } from 'prisma/config';

/**
 * Client generation config — **schema only, no connection string**.
 *
 * `prisma.config.ts` resolves `DATABASE_URL` with `env()`, which throws when the
 * variable is absent. That is exactly right for `migrate` (a migration run
 * against an unknown database must stop), but `generate` only reads the schema
 * and never opens a connection.
 *
 * Image builds use this config — `prisma generate --config prisma/generate.config.ts`
 * — so the Docker image can compile the client without being handed a database
 * URL at build time. The connection string stays a runtime-only value supplied by
 * the platform, and no placeholder for it ever reaches the Dockerfile.
 */
export default defineConfig({
  // Resolved relative to this file's directory, so it is `schema.prisma`, not
  // `prisma/schema.prisma`.
  schema: 'schema.prisma',
});
