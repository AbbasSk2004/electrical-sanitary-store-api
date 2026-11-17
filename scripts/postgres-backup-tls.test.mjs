import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import pg from 'pg';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const adminUrl = process.env.BACKUP_TEST_ADMIN_URL;
const archiveFile = process.env.BACKUP_TEST_ARCHIVE_FILE;

test('loopback recovery overrides inherited production connection and TLS settings', {
  skip: !adminUrl || !archiveFile ? 'Provide BACKUP_TEST_ADMIN_URL and an existing BACKUP_TEST_ARCHIVE_FILE explicitly.' : false,
}, async (t) => {
  const parsed = new URL(adminUrl);
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    throw new Error('TLS regression testing requires a loopback PostgreSQL administrator.');
  }
  const file = resolve(archiveFile);
  const manifest = JSON.parse(await readFile(`${file}.json`, 'utf8'));
  const database = `tls_context_${Date.now()}_${process.pid}_restore_test`;
  const admin = new pg.Client({ host: parsed.hostname.replace(/^\[|\]$/g, ''), port: Number(parsed.port || 5432),
    user: decodeURIComponent(parsed.username), password: decodeURIComponent(parsed.password),
    database: decodeURIComponent(parsed.pathname.slice(1)), ssl: false });
  await admin.connect();
  try { await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`); }
  finally { await admin.end(); }
  await mkdir(join(projectRoot, 'backups'), { recursive: true });
  const directory = await mkdtemp(join(projectRoot, 'backups', 'tls-context-'));
  const poisonedCa = join(directory, 'untrusted-source-ca.pem');
  await writeFile(poisonedCa, 'Intentionally invalid CA fixture. Local recovery must not use this file.\n', { mode: 0o600 });
  const target = new URL(parsed);
  target.pathname = `/${database}`;
  target.search = '?sslmode=disable';
  const result = spawnSync(process.execPath, ['scripts/postgres-backup.mjs', 'verify-restore', '--file', file], {
    cwd: projectRoot, encoding: 'utf8', windowsHide: true, timeout: 120000,
    env: { ...process.env, RESTORE_TEST_DATABASE_URL: target.href,
      // None of these settings may control either the Node verifier or pg_restore.
      DATABASE_SSL_CA_FILE: poisonedCa, PGSSLROOTCERT: poisonedCa, PGSSLMODE: 'verify-full',
      PGHOST: 'never-connect.example.invalid', PGHOSTADDR: '192.0.2.1', PGPORT: '1',
      PGUSER: 'wrong_source_role', PGPASSWORD: 'disposable-wrong-source-password', PGDATABASE: 'store_db',
      PGSERVICE: 'nonexistent_source_service', PGSERVICEFILE: join(directory, 'missing-service.conf'),
      PGPASSFILE: join(directory, 'missing-password-file'),
      PG_BACKUP_DATABASE_URL: 'postgresql://never-connect@never-connect.example.invalid/store_db?sslmode=verify-full',
    },
  });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  const output = JSON.parse(result.stdout);
  assert.equal(output.status, 'Completed');
  assert.equal(output.tables_verified, Object.keys(manifest.snapshot.tables).length);
  assert.equal(output.full_row_fingerprints, 'match');
  t.diagnostic('Existing archive preserved; restored only into a new loopback test database. No source database was contacted.');
});
