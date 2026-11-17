#!/usr/bin/env node
// Retired MySQL-only importer. Its prior implementation could drop target data.
// Original source schema/migrations remain in prisma/mysql-history/.
console.error(
  'This MySQL-only importer is retired. Use scripts/migrate-postgresql.mjs with the reviewed PostgreSQL baseline and an empty target.',
);
process.exitCode = 1;
