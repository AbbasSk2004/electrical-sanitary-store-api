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

const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/store_test';

let parsed;
let databaseName;
try {
  parsed = new URL(testDatabaseUrl);
  databaseName = parsed.pathname.slice(1);
} catch {
  console.error('TEST_DATABASE_URL must be a valid PostgreSQL URL.');
  process.exit(1);
}

// These checks run before loading the driver or opening any connection. This
// script only prepares disposable loopback databases, never a hosted service.
if (
  !['postgres:', 'postgresql:'].includes(parsed.protocol) ||
  !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname) ||
  !/^[a-zA-Z0-9_]+_(test|restore)$/.test(databaseName) ||
  (parsed.searchParams.has('schema') && parsed.searchParams.get('schema') !== 'public') ||
  (parsed.searchParams.has('sslmode') && parsed.searchParams.get('sslmode') !== 'disable')
) {
  console.error(
    'Test setup requires a loopback PostgreSQL database ending in _test or _restore, ' +
      'using the public schema and local TLS disabled.',
  );
  process.exit(1);
}

console.log(`Preparing local PostgreSQL test database "${databaseName}"…`);
const { Client } = await import('pg');
const connection = new Client({
  host: parsed.hostname === '[::1]' ? '::1' : parsed.hostname,
  port: parsed.port ? Number(parsed.port) : 5432,
  user: decodeURIComponent(parsed.username || 'postgres'),
  password: decodeURIComponent(parsed.password || ''),
  database: 'postgres',
  ssl: false,
  connectionTimeoutMillis: 10_000,
  options: '-c timezone=UTC',
});

try {
  await connection.connect();
  const version = await connection.query("SELECT current_setting('server_version_num') AS version");
  if (Number(version.rows[0].version) < 180000) {
    throw new Error('POSTGRESQL_18_REQUIRED');
  }
  const exists = await connection.query('SELECT 1 FROM pg_database WHERE datname = $1', [
    databaseName,
  ]);
  if (exists.rowCount === 0) {
    // The whitelist above forbids identifier metacharacters; quoting preserves
    // exact case without allowing the database name to become executable SQL.
    await connection.query(`CREATE DATABASE "${databaseName}"`);
  }
} catch (error) {
  if (error.code !== '42P04') {
    console.error(
      error.message === 'POSTGRESQL_18_REQUIRED'
        ? 'PostgreSQL 18 or newer is required for the case/accent insensitive schema.'
        : 'Failed to prepare the local test database. Check the local PostgreSQL service and test credentials.',
    );
    process.exitCode = 1;
  }
} finally {
  await connection.end();
}
if (process.exitCode) process.exit(process.exitCode);

console.log('  ✓ database exists');
const prismaCli = resolve(projectRoot, 'node_modules', 'prisma', 'build', 'index.js');
const result = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
  cwd: projectRoot,
  stdio: 'inherit',
  env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: testDatabaseUrl },
});

if (result.status !== 0 || result.error) {
  console.error('  ✗ migrations failed');
  process.exit(result.status ?? 1);
}

console.log('  ✓ migrations applied');
console.log('\nTest database ready. Run the suite with: npm run test:e2e\n');
