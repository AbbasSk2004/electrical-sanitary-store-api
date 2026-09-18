#!/usr/bin/env node
/**
 * Prepares the database used by the end-to-end tests.
 *
 * Creates `store_test` if it does not exist and applies every migration. Run it
 * once after cloning, and again whenever a migration is added:
 *
 *   npm run db:test:setup
 *
 * The test database is kept separate from the development one on purpose. The e2e
 * suite writes real rows — that is the whole point of it — and pointing it at the
 * development database would slowly destroy the sample data you use to look at the
 * UI.
 *
 * The database name is always taken from `TEST_DATABASE_URL` (or the default
 * below), never from `DATABASE_URL`, so running this by accident cannot touch the
 * development database.
 */

import { spawnSync } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const TEST_DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'mysql://root@127.0.0.1:3306/store_test';

const parsed = new URL(TEST_DATABASE_URL);
const databaseName = parsed.pathname.replace(/^\//, '');

if (!databaseName) {
  console.error(`TEST_DATABASE_URL does not name a database: ${TEST_DATABASE_URL}`);
  process.exit(1);
}

// A blunt safety rail: this script creates and migrates, and is never the right
// tool for a database that holds a real shop's records.
if (/prod|live|real/i.test(databaseName)) {
  console.error(`Refusing to prepare "${databaseName}": that name looks like a production database.`);
  process.exit(1);
}

console.log(`Preparing test database "${databaseName}"…`);

const mariadb = await import('mariadb');

const connection = await mariadb.createConnection({
  host: parsed.hostname || '127.0.0.1',
  port: parsed.port ? Number(parsed.port) : 3306,
  user: decodeURIComponent(parsed.username || 'root'),
  password: decodeURIComponent(parsed.password || ''),
  // No database: we are about to create it.
  multipleStatements: false,
});

await connection.query(
  `CREATE DATABASE IF NOT EXISTS \`${databaseName}\` CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`,
);
await connection.end();

console.log(`  ✓ database exists`);

const result = spawnSync(
  process.platform === 'win32' ? 'npx.cmd' : 'npx',
  ['prisma', 'migrate', 'deploy'],
  {
    cwd: projectRoot,
    stdio: 'inherit',
    env: { ...process.env, DATABASE_URL: TEST_DATABASE_URL },
  },
);

if (result.status !== 0) {
  console.error('  ✗ migrations failed');
  process.exit(result.status ?? 1);
}

console.log(`  ✓ migrations applied`);
console.log(`\nTest database ready. Run the suite with: npm run test:e2e\n`);
