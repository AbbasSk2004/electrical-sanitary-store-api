import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import pg from 'pg';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const adminUrl = process.env.BACKUP_TEST_ADMIN_URL;
const skip = !adminUrl ? 'Set BACKUP_TEST_ADMIN_URL explicitly to a local disposable PostgreSQL administrator.' : false;

test('unresolvable PostgreSQL host reports an actionable diagnosis without leaking credentials', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'postgres-backup-diagnostics-'));
  const caFile = join(directory, 'ca.pem');
  await writeFile(caFile, 'Disposable CA fixture for DNS failure diagnostics.\n', { mode: 0o600 });
  try {
    const result = spawnSync(process.execPath, ['scripts/postgres-backup.mjs', 'backup', '--file', join(directory, 'fixture.dump')], {
      cwd: projectRoot, encoding: 'utf8', windowsHide: true, timeout: 30000,
      env: { ...process.env, DATABASE_SSL_CA_FILE: caFile,
        PG_BACKUP_DATABASE_URL: 'postgresql://diagnostic_user:fixture-password@postgres-host.invalid:5432/defaultdb?sslmode=verify-full' },
    });
    if (result.error) throw result.error;
    assert.equal(result.status, 1);
    assert.match(result.stderr, /host name did not resolve/i);
    assert.doesNotMatch(result.stderr, /fixture-password|postgres-host\.invalid/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test('PostgreSQL archive round trip preserves all rows and rejects unsafe recovery', { skip }, async (t) => {
  const parsed = new URL(adminUrl);
  if (!['postgres:', 'postgresql:'].includes(parsed.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname)) {
    throw new Error('BACKUP_TEST_ADMIN_URL must reference a loopback PostgreSQL instance.');
  }
  // No dotenv or production URL fallback. Generated names cannot match a
  // production database; CREATE only, with no DROP/TRUNCATE even at cleanup.
  const runId = `${Date.now()}_${process.pid}`;
  const sourceName = `backup_${runId}_fixture_test`;
  const restoreName = `backup_${runId}_restore_test`;
  const occupiedName = `backup_${runId}_occupied_restore_test`;
  function urlFor(database) {
    const url = new URL(parsed);
    url.pathname = `/${database}`;
    url.search = '?sslmode=disable';
    return url.href;
  }
  const admin = new pg.Client({ connectionString: adminUrl, ssl: false });
  await admin.connect();
  try {
    for (const database of [sourceName, restoreName, occupiedName]) {
      await admin.query(`CREATE DATABASE "${database}" TEMPLATE template0`);
    }
  } finally { await admin.end(); }
  const source = new pg.Client({ connectionString: urlFor(sourceName), ssl: false });
  await source.connect();
  try {
    await source.query(`
      CREATE COLLATION public.mysql_unicode_ci (provider = icu, locale = 'und-u-ks-level1', deterministic = false);
      CREATE TYPE public.receipt_state AS ENUM ('pending', 'settled');
      CREATE TABLE public.accounts (id SERIAL PRIMARY KEY,
        name text COLLATE public.mysql_unicode_ci UNIQUE NOT NULL);
      CREATE TABLE public.receipts (id SERIAL PRIMARY KEY,
        account_id integer NOT NULL REFERENCES public.accounts(id),
        amount numeric(18,4) NOT NULL, state public.receipt_state NOT NULL,
        happened_at timestamp(6) NOT NULL, metadata jsonb NOT NULL,
        note text, CONSTRAINT finite_amount CHECK (amount <> 'NaN'::numeric));
      CREATE INDEX receipts_happened_at_idx ON public.receipts(happened_at);
      CREATE FUNCTION public.receipt_note() RETURNS trigger LANGUAGE plpgsql AS
        'BEGIN NEW.note := coalesce(NEW.note, ''ملاحظة''); RETURN NEW; END';
      CREATE TRIGGER receipts_note BEFORE INSERT ON public.receipts
        FOR EACH ROW EXECUTE FUNCTION public.receipt_note();
      CREATE VIEW public.receipt_totals AS SELECT account_id, sum(amount) AS total FROM public.receipts GROUP BY account_id;
      INSERT INTO public.accounts(name) VALUES ('حساب كهرباء');
      INSERT INTO public.receipts(account_id, amount, state, happened_at, metadata)
        SELECT 1, CASE WHEN n=1 THEN '99999999999999.9999'::numeric
          WHEN n=2 THEN '-0.0001'::numeric WHEN n=3 THEN 0 ELSE '123.4500'::numeric END,
          'settled', '2026-11-17 10:20:30.123456'::timestamp,
          jsonb_build_object('unicode', 'العربية', 'sequence', n)
        FROM generate_series(1,1005) n;
    `);
  } finally { await source.end(); }
  await mkdir(join(projectRoot, 'backups'), { recursive: true });
  const directory = await mkdtemp(join(projectRoot, 'backups', 'integration-'));
  const archive = join(directory, 'fixture.dump');
  function command(action, file = archive, restoreUrl = urlFor(restoreName)) {
    const result = spawnSync(process.execPath, ['scripts/postgres-backup.mjs', action, '--file', file], {
      cwd: projectRoot, env: { ...process.env, PG_BACKUP_DATABASE_URL: urlFor(sourceName),
        RESTORE_TEST_DATABASE_URL: restoreUrl }, encoding: 'utf8', windowsHide: true,
      timeout: 120000, maxBuffer: 1024 * 1024,
    });
    if (result.error) throw result.error;
    return result;
  }
  await t.test('custom archive, checksum and manifest created from consistent source snapshot', () => {
    const result = command('backup');
    assert.equal(result.status, 0, result.stderr);
    assert.match(result.stdout, /Needs Restore Verification/);
  });
  await t.test('complete restore matches >1 fingerprint batch and exact decimal/date/enum/JSON values', async () => {
    const result = command('verify-restore');
    assert.equal(result.status, 0, result.stderr);
    const report = JSON.parse(await readFile(`${archive}.restore-verified.json`, 'utf8'));
    assert.equal(report.status, 'Completed');
    assert.equal(report.all_rows_compared, true);
    assert.ok(report.tables.every((table) => table.full_row_fingerprint_match));
    const restored = new pg.Client({ connectionString: urlFor(restoreName), ssl: false });
    await restored.connect();
    try {
      const rows = (await restored.query(`SELECT amount::text, happened_at::text, note
        FROM public.receipts ORDER BY id LIMIT 3`)).rows;
      assert.deepEqual(rows.map((row) => row.amount), ['99999999999999.9999', '-0.0001', '0.0000']);
      assert.equal(rows[0].happened_at, '2026-11-17 10:20:30.123456');
      assert.equal(rows[0].note, 'ملاحظة');
      assert.equal((await restored.query(`SELECT count(*)::text AS count FROM public.receipts`)).rows[0].count, '1005');
      await assert.rejects(restored.query(`INSERT INTO public.receipts(account_id,amount,state,happened_at,metadata)
        VALUES (99999,1,'pending',now(),'{}')`), (error) => error.code === '23503');
    } finally { await restored.end(); }
  });
  await t.test('inspection reports successful matching recovery evidence', () => {
    const result = command('inspect');
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).restore_verified, true);
  });
  await t.test('existing archive is never overwritten', () => {
    const result = command('backup');
    assert.equal(result.status, 1);
    assert.match(result.stderr, /already exists/);
  });
  await t.test('nonempty target is refused and existing data remains intact', async () => {
    const occupied = new pg.Client({ connectionString: urlFor(occupiedName), ssl: false });
    await occupied.connect();
    try {
      await occupied.query(`CREATE TABLE public.witness(value text); INSERT INTO public.witness VALUES ('preserve');`);
      const result = command('verify-restore', archive, urlFor(occupiedName));
      assert.equal(result.status, 1);
      assert.match(result.stderr, /not empty/);
      assert.equal((await occupied.query('SELECT value FROM public.witness')).rows[0].value, 'preserve');
    } finally { await occupied.end(); }
  });
  await t.test('remote and production-shaped restore URLs stop before any connection', () => {
    const remote = new URL(urlFor(restoreName));
    remote.hostname = 'db.example.invalid';
    remote.search = '?sslmode=verify-full';
    const first = command('verify-restore', archive, remote.href);
    assert.equal(first.status, 1);
    // No remote CA is present; either CA validation or the loopback guard stops.
    assert.match(first.stderr, /DATABASE_SSL_CA_FILE|loopback/);
    const second = command('verify-restore', archive, urlFor('store_db'));
    assert.equal(second.status, 1);
    assert.match(second.stderr, /loopback host and a database name ending/);
  });
  await t.test('corrupt archive checksum stops before restoring', async () => {
    const corruptDirectory = join(directory, 'corrupt');
    await mkdir(corruptDirectory);
    const corrupt = join(corruptDirectory, 'fixture.dump');
    for (const suffix of ['', '.json', '.sha256']) await copyFile(`${archive}${suffix}`, `${corrupt}${suffix}`);
    const content = await readFile(corrupt);
    content[content.length - 1] ^= 1;
    await writeFile(corrupt, content);
    const result = command('verify-restore', corrupt, urlFor(occupiedName));
    assert.equal(result.status, 1);
    assert.match(result.stderr, /SHA-256 checksum does not match/);
  });
  await t.test('verified archive bundle encrypts and decrypts without changing bytes',
    { skip: !process.env.GPG_BINARY ? 'Set GPG_BINARY to test local encryption/decryption.' : false }, async () => {
      const bundle = join(directory, 'verified-backup.tar');
      const encrypted = `${bundle}.gpg`;
      const decrypted = join(directory, 'recovered-backup.tar');
      const gnupgHome = join(directory, 'gnupg');
      await mkdir(gnupgHome, { mode: 0o700 });
      const pack = spawnSync('tar', ['-cf', bundle, '-C', directory, 'fixture.dump', 'fixture.dump.sha256',
        'fixture.dump.json', 'fixture.dump.restore-verified.json'], { encoding: 'utf8', windowsHide: true, timeout: 30000 });
      assert.equal(pack.status, 0, pack.stderr);
      const common = ['--batch', '--no-symkey-cache', '--pinentry-mode', 'loopback', '--passphrase-fd', '0'];
      // Git for Windows' bundled GPG embeds a Unix default agent path. Select
      // its adjacent agent explicitly when testing from a native Node process.
      if (process.platform === 'win32') {
        common.push('--agent-program', join(dirname(process.env.GPG_BINARY), 'gpg-agent.exe').replaceAll('\\', '/'));
      }
      let homeForGpg = gnupgHome.replaceAll('\\', '/');
      if (/\/git\/usr\/bin\/gpg\.exe$/i.test(process.env.GPG_BINARY.replaceAll('\\', '/'))) {
        // MSYS Unix sockets reject a colon in their path, so Git GPG needs its
        // mounted drive path for GNUPGHOME rather than the native drive prefix.
        homeForGpg = homeForGpg.replace(/^([A-Za-z]):/, (_, drive) => `/${drive.toLowerCase()}`);
      }
      const options = { input: 'disposable-backup-encryption-fixture\n', encoding: 'utf8', windowsHide: true,
        timeout: 30000, env: { ...process.env, GNUPGHOME: homeForGpg } };
      try {
        const encrypt = spawnSync(process.env.GPG_BINARY,
          [...common, '--symmetric', '--cipher-algo', 'AES256', '--output', encrypted, bundle], options);
        assert.equal(encrypt.status, 0, encrypt.stderr);
        const decrypt = spawnSync(process.env.GPG_BINARY, [...common, '--output', decrypted, '--decrypt', encrypted], options);
        assert.equal(decrypt.status, 0, decrypt.stderr);
        const originalHash = createHash('sha256').update(await readFile(bundle)).digest('hex');
        const recoveredHash = createHash('sha256').update(await readFile(decrypted)).digest('hex');
        assert.equal(recoveredHash, originalHash);
        assert.notEqual(createHash('sha256').update(await readFile(encrypted)).digest('hex'), originalHash);
      } finally {
        const configBinary = join(dirname(process.env.GPG_BINARY), process.platform === 'win32' ? 'gpgconf.exe' : 'gpgconf');
        const stop = spawnSync(configBinary, ['--kill', 'gpg-agent'], options);
        assert.equal(stop.status, 0, 'The isolated fixture GPG agent could not be stopped.');
      }
    });
  t.diagnostic('Isolated fixture databases and private archive evidence retained for inspection; no production connection used.');
});
