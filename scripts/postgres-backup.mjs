#!/usr/bin/env node
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync } from 'node:fs';
import { chmod, link, mkdir, readFile, stat, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

import { checkPostgresSnapshot, comparePostgresSnapshots, snapshotPostgres } from './lib/postgres-verification.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const usage = `PostgreSQL backup and safe recovery verification

  node scripts/postgres-backup.mjs backup [--file <new-archive.dump>]
  node scripts/postgres-backup.mjs inspect --file <archive.dump>
  node scripts/postgres-backup.mjs verify-restore --file <archive.dump>

Backup requires PG_BACKUP_DATABASE_URL. Restore requires RESTORE_TEST_DATABASE_URL,
a loopback PostgreSQL host and a database name ending in _restore_test. Both URLs
must be supplied through the environment, never as command arguments. The script
does not load .env. PG_BIN_DIR optionally selects the PostgreSQL client directory.
Remote connections require sslmode=verify-full and DATABASE_SSL_CA_FILE.
`;

function argumentsFor(values) {
  const [command, ...rest] = values;
  if (!command || command === '--help' || command === '-h') return { command: 'help' };
  if (!['backup', 'inspect', 'verify-restore'].includes(command)) throw new Error('Unknown backup command. Use --help.');
  let file;
  for (let index = 0; index < rest.length; index += 1) {
    if (rest[index] !== '--file' || file || !rest[index + 1] || rest[index + 1].startsWith('--')) {
      throw new Error('Only one --file argument is accepted.');
    }
    file = rest[++index];
  }
  if (command !== 'backup' && !file) throw new Error('Select an archive with --file.');
  const timestamp = new Date().toISOString().replaceAll(':', '-');
  return { command, file: resolve(file ?? join(projectRoot, 'backups', `postgres_${timestamp}.dump`)) };
}

function connectionFor(raw) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('The required PostgreSQL URL is missing or invalid.'); }
  if (!['postgres:', 'postgresql:'].includes(url.protocol)) throw new Error('Only PostgreSQL URLs are accepted.');
  const database = decodeURIComponent(url.pathname.slice(1));
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (!database || database.includes('/') || !url.username || !host) throw new Error('PostgreSQL URL requires host, username and database.');
  const local = ['127.0.0.1', 'localhost', '::1'].includes(host.toLowerCase());
  const sslmode = url.searchParams.get('sslmode') ?? (local ? 'disable' : 'verify-full');
  if ((!local && sslmode !== 'verify-full') || (local && !['disable', 'verify-full'].includes(sslmode))) {
    throw new Error('Remote PostgreSQL requires sslmode=verify-full; local tests may use sslmode=disable.');
  }
  for (const key of url.searchParams.keys()) {
    if (key !== 'sslmode') throw new Error('Backup URLs accept only sslmode; configure CA using DATABASE_SSL_CA_FILE.');
  }
  const caFile = process.env.DATABASE_SSL_CA_FILE;
  if (sslmode === 'verify-full' && (!caFile || !existsSync(caFile))) {
    throw new Error('Set DATABASE_SSL_CA_FILE to the trusted Aiven CA certificate.');
  }
  const endpoint = `${host.toLowerCase()}:${url.port || '5432'}/${database}`;
  return {
    local, database, endpoint,
    config: { host, port: Number(url.port || 5432), user: decodeURIComponent(url.username),
      password: decodeURIComponent(url.password), database, connectionTimeoutMillis: 15000,
      application_name: 'store-backup-verification',
      ...(sslmode === 'verify-full' ? { ssl: { ca: undefined, rejectUnauthorized: true } } : { ssl: false }) },
    caFile: sslmode === 'verify-full' ? caFile : null,
    environment: { PGHOST: host, PGPORT: url.port || '5432', PGUSER: decodeURIComponent(url.username),
      PGPASSWORD: decodeURIComponent(url.password), PGDATABASE: database, PGSSLMODE: sslmode,
      PGCONNECT_TIMEOUT: '15', PGAPPNAME: 'store-backup',
      ...(sslmode === 'verify-full' ? { PGSSLROOTCERT: resolve(caFile) } : {}) },
  };
}

async function connect(connection) {
  const config = { ...connection.config };
  if (connection.caFile) config.ssl = { ca: await readFile(connection.caFile, 'utf8'), rejectUnauthorized: true };
  const client = new pg.Client(config);
  await client.connect();
  return client;
}

function safeConnectionDiagnosis(error) {
  const code = typeof error?.code === 'string' ? error.code : '';
  if (code === 'ENOTFOUND') return 'PostgreSQL host name did not resolve; the Aiven service may be powered off or its endpoint may have changed.';
  if (code === 'EAI_AGAIN') return 'PostgreSQL host name resolution failed temporarily; retry after DNS recovers.';
  if (code === 'ECONNREFUSED') return 'PostgreSQL connection was refused; verify the service is running, the port, and network restrictions.';
  if (code === 'ECONNRESET') return 'PostgreSQL connection was reset before the session completed.';
  if (code === 'ETIMEDOUT') return 'PostgreSQL connection timed out; verify the service is running and reachable from this runner.';
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') return 'PostgreSQL host is unreachable from this runner.';
  if (code === '28P01' || code === '28000') return 'PostgreSQL authentication failed; verify the backup role credentials in POSTGRES_BACKUP_DATABASE_URL.';
  if (code === '3D000') return 'PostgreSQL database does not exist; verify the database name in POSTGRES_BACKUP_DATABASE_URL.';
  if (code === '53300') return 'PostgreSQL rejected the connection because the connection limit was reached.';
  if (code === '57P03') return 'PostgreSQL is starting up or recovering; retry after the service is ready.';
  if (/CERT|TLS|SSL|SELF_SIGNED|UNABLE_TO_VERIFY/i.test(code)) {
    return 'PostgreSQL TLS verification failed; verify DATABASE_SSL_CA_FILE and the server hostname.';
  }
  return null;
}

function binary(name) {
  return process.env.PG_BIN_DIR ? join(process.env.PG_BIN_DIR, `${name}${process.platform === 'win32' ? '.exe' : ''}`) : name;
}

async function runTool(name, args, connection, { capture = false } = {}) {
  // No shell and no URL in argv. Never echo stderr: PostgreSQL errors can
  // contain credentials, row values, or customer data.
  const environment = { ...process.env, ...connection?.environment };
  // Prevent inherited libpq settings from weakening this connection or routing
  // it through an unintended service/configuration file.
  for (const key of ['PGSERVICE', 'PGSERVICEFILE', 'PGPASSFILE', 'PGOPTIONS', 'PGHOSTADDR', 'PGSSLCERT', 'PGSSLKEY']) delete environment[key];
  if (!connection?.caFile) delete environment.PGSSLROOTCERT;
  return new Promise((accept, reject) => {
    const child = spawn(binary(name), args, { env: environment, shell: false, windowsHide: true,
      stdio: ['ignore', capture ? 'pipe' : 'ignore', 'pipe'], timeout: 30 * 60 * 1000 });
    let output = '';
    let stderrBytes = 0;
    child.stdout?.on('data', (chunk) => { output += chunk.toString('utf8'); });
    child.stderr.on('data', (chunk) => { stderrBytes += chunk.length; });
    child.on('error', () => reject(new Error(`${name} could not start; configure PG_BIN_DIR or PATH.`)));
    child.on('close', (code) => {
      if (code !== 0) reject(new Error(`${name} failed (exit ${code}); diagnostic details were suppressed to protect data.`));
      else if (stderrBytes > 0) reject(new Error(`${name} produced warnings (${stderrBytes} diagnostic bytes); this backup was not accepted.`));
      else accept(output);
    });
  });
}

async function checksum(file) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

async function writeJson(file, data) {
  await writeFile(file, `${JSON.stringify(data, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}

async function snapshot(client) {
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  try {
    const result = await snapshotPostgres(client, { schema: null });
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function backup(file) {
  const connection = connectionFor(process.env.PG_BACKUP_DATABASE_URL);
  if (existsSync(file) || existsSync(`${file}.partial`) || existsSync(`${file}.json`) || existsSync(`${file}.sha256`)) {
    throw new Error('Backup output already exists; choose a new filename. Nothing was overwritten.');
  }
  await mkdir(dirname(file), { recursive: true, mode: 0o700 });
  // Reserve the partial path atomically so two runs cannot share an output.
  await writeFile(`${file}.partial`, '', { flag: 'wx', mode: 0o600 });
  const created = new Date().toISOString();
  let client;
  let stage = 'connection';
  let integrityErrors = [];
  try {
    client = await connect(connection);
    const databaseVersion = (await client.query('SHOW server_version')).rows[0].server_version;
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const exportedSnapshot = (await client.query('SELECT pg_export_snapshot() AS snapshot')).rows[0].snapshot;
    stage = 'fingerprint';
    const expected = await snapshotPostgres(client, { schema: null });
    integrityErrors = checkPostgresSnapshot(expected);
    if (integrityErrors.length) throw new Error('Source integrity checks failed; review the failure report.');
    stage = 'dump';
    await runTool('pg_dump', ['--format=custom', '--no-owner', '--no-privileges', '--no-password',
      `--snapshot=${exportedSnapshot}`, `--file=${file}.partial`], connection);
    await client.query('COMMIT');
    stage = 'archive inspection';
    await runTool('pg_restore', ['--list', `${file}.partial`], undefined);
    await chmod(`${file}.partial`, 0o600);
    // Hard-link creation refuses an existing final path; rename would overwrite
    // a concurrently created destination on some operating systems.
    await link(`${file}.partial`, file);
    await unlink(`${file}.partial`);
    const digest = await checksum(file);
    await writeFile(`${file}.sha256`, `${digest}  ${basename(file)}\n`, { flag: 'wx', mode: 0o600 });
    await writeJson(`${file}.json`, {
      format: 1, status: 'Needs Restore Verification', created_at: created,
      completed_at: new Date().toISOString(), database_version: databaseVersion,
      archive: basename(file), size_bytes: (await stat(file)).size, sha256: digest,
      source_endpoint_sha256: createHash('sha256').update(connection.endpoint).digest('hex'),
      snapshot: expected,
    });
    console.log(JSON.stringify({ status: 'Needs Restore Verification', archive: file,
      tables: Object.keys(expected.tables).length, sha256: digest }));
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    const diagnosis = safeConnectionDiagnosis(error);
    const failure = { status: 'Blocked', stage, created_at: created, failed_at: new Date().toISOString(),
      errors: integrityErrors, reason: diagnosis ?? 'Suppressed diagnostic details.',
      message: 'Backup failed; no archive was certified. Partial files are preserved for private inspection.' };
    await writeJson(`${file}.failed.json`, failure).catch(() => {});
    throw error;
  } finally {
    if (client) await client.end().catch(() => {});
  }
}

async function loadArchive(file) {
  let manifest;
  let expectedChecksum;
  try {
    manifest = JSON.parse(await readFile(`${file}.json`, 'utf8'));
    expectedChecksum = (await readFile(`${file}.sha256`, 'utf8')).trim().split(/\s+/)[0];
  } catch { throw new Error('Archive checksum or manifest is missing/unreadable.'); }
  if (manifest.format !== 1 || manifest.snapshot?.format !== 1 || manifest.archive !== basename(file) ||
    !/^[a-f0-9]{64}$/.test(expectedChecksum) || manifest.sha256 !== expectedChecksum) {
    throw new Error('Archive manifest/checksum is invalid.');
  }
  if (await checksum(file) !== expectedChecksum) throw new Error('Backup SHA-256 checksum does not match. Restore stopped.');
  if ((await stat(file)).size !== manifest.size_bytes) throw new Error('Backup size does not match manifest.');
  await runTool('pg_restore', ['--list', file], undefined);
  return manifest;
}

async function inspect(file) {
  const manifest = await loadArchive(file);
  let restoreVerified = false;
  try {
    const report = JSON.parse(await readFile(`${file}.restore-verified.json`, 'utf8'));
    restoreVerified = report.status === 'Completed' && report.archive_sha256 === manifest.sha256;
  } catch { /* No matching successful recovery evidence. */ }
  console.log(JSON.stringify({ status: 'Completed', archive: file, checksum_verified: true,
    archive_list_readable: true, database_version: manifest.database_version,
    tables: Object.keys(manifest.snapshot.tables).length,
    restore_verified: restoreVerified }));
}

async function verifyRestore(file) {
  // All guards run before the first write to the test database.
  const connection = connectionFor(process.env.RESTORE_TEST_DATABASE_URL);
  if (!connection.local || !/^[A-Za-z0-9_]+_restore_test$/.test(connection.database)) {
    throw new Error('Restore verification requires a loopback host and a database name ending in _restore_test.');
  }
  const manifest = await loadArchive(file);
  const identity = createHash('sha256').update(connection.endpoint).digest('hex');
  if (identity === manifest.source_endpoint_sha256) throw new Error('Restore target equals the backup source; operation refused.');
  let client;
  let stage = 'target connection';
  try {
    client = await connect(connection);
    stage = 'empty target validation';
    const tables = (await client.query(`SELECT count(*)::text AS count FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname <> 'information_schema'
      AND n.nspname NOT LIKE 'pg\\_%' AND c.relkind IN ('r', 'p', 'S', 'v', 'm', 'f')`)).rows[0].count;
    const functions = (await client.query(`SELECT count(*)::text AS count FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname <> 'information_schema' AND n.nspname NOT LIKE 'pg\\_%'`)).rows[0].count;
    if (tables !== '0' || functions !== '0') throw new Error('Restore target is not empty. No objects were deleted or overwritten.');
    await client.end();
    client = undefined;
    stage = 'restore';
    await runTool('pg_restore', ['--no-owner', '--no-privileges', '--no-password', '--exit-on-error',
      '--single-transaction', '--dbname', connection.database, file], connection);
    client = await connect(connection);
    stage = 'full reconciliation';
    const restored = await snapshot(client);
    const result = comparePostgresSnapshots(manifest.snapshot, restored);
    const report = { ...result, archive_sha256: manifest.sha256, verified_at: new Date().toISOString(),
      checksum_verified: true, archive_list_readable: true, restore_completed: true,
      all_rows_compared: true, sequences_compared: true, constraints_compared: true };
    // Do not overwrite earlier verification evidence: each run receives its own
    // timestamp. A stable success marker is created only on the first success.
    const stamp = new Date().toISOString().replaceAll(':', '-');
    await writeJson(`${file}.restore-${stamp}.json`, report);
    if (result.status !== 'Completed') throw new Error('Restored data failed full reconciliation. Review the private restore report.');
    if (!existsSync(`${file}.restore-verified.json`)) await writeJson(`${file}.restore-verified.json`, report);
    console.log(JSON.stringify({ status: 'Completed', archive: file, tables_verified: result.tables.length,
      full_row_fingerprints: 'match', foreign_keys: 'valid', sequences: 'match' }));
  } catch (error) {
    const stamp = new Date().toISOString().replaceAll(':', '-');
    await writeJson(`${file}.restore-failed-${stamp}.json`, {
      status: 'Blocked', stage, archive_sha256: manifest.sha256, failed_at: new Date().toISOString(),
      reason: safeConnectionDiagnosis(error) ?? 'Suppressed diagnostic details.',
      message: 'Restore verification failed; raw diagnostic details were suppressed to protect data.',
    }).catch(() => {});
    throw error;
  } finally {
    if (client) await client.end().catch(() => {});
  }
}

try {
  const { command, file } = argumentsFor(process.argv.slice(2));
  if (command === 'help') console.log(usage);
  else if (command === 'backup') await backup(file);
  else if (command === 'inspect') await inspect(file);
  else await verifyRestore(file);
} catch (error) {
  // Only our explicit messages are safe to print; pg messages are suppressed.
  const safe = /^(Unknown backup|Only one --file|Select an archive|The required PostgreSQL|Only PostgreSQL|PostgreSQL URL|Remote PostgreSQL|Backup URLs|Set DATABASE_SSL_CA_FILE|Backup output|Invalid fingerprint|Source integrity|pg_dump |pg_restore |Archive checksum|Archive manifest|Backup SHA-256|Backup size|Restore verification|Restore target|Restored data)/.test(error.message);
  console.error(safe ? error.message : safeConnectionDiagnosis(error) ??
    'Database backup/recovery failed; raw diagnostics were suppressed to protect credentials and records.');
  process.exitCode = 1;
}
