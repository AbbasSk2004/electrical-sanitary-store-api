#!/usr/bin/env node
/** Regression tests for lossless conversion and a disposable PG import. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import {
  digest,
  copySuppliedMysqlBackup,
  financialSummary,
  insertionOrder,
  normalizeValue,
  parseMysqlBaseline,
  rowFingerprint,
} from './lib/migration-schema.mjs';

const baseline = resolve('prisma/mysql-history/migrations/20260916105529_init/migration.sql');
const tables = parseMysqlBaseline(baseline);
const column = (table, name) =>
  tables.find((item) => item.name === table).columns.find((item) => item.name === name);

test('preserves decimal precision and rejects lossy values before SQL', () => {
  assert.equal(normalizeValue(column('products', 'cost_price'), '99999999.9999'), '99999999.9999');
  assert.equal(normalizeValue(column('expenses', 'amount'), '-1234567890.12'), '-1234567890.12');
  assert.equal(normalizeValue(column('sales', 'total_amount'), '0'), '0.00');
  assert.throws(() => normalizeValue(column('products', 'cost_price'), '1.00001'), /rounding/);
  assert.throws(
    () => normalizeValue(column('products', 'cost_price'), '100000000.0000'),
    /precision/,
  );
  assert.throws(() => normalizeValue(column('sales', 'total_amount'), 'NaN'), /precision/);
  assert.throws(() => normalizeValue(column('sales', 'total_amount'), '1e3'), /precision/);
});
test('preserves millisecond UTC dates and stops zero/invalid dates', () => {
  assert.equal(
    normalizeValue(column('sales', 'sale_date'), '2019-10-27 02:30:00.456'),
    '2019-10-27 02:30:00.456',
  );
  assert.equal(normalizeValue(column('admins', 'last_login_at'), null), null);
  assert.throws(
    () => normalizeValue(column('sales', 'sale_date'), '0000-00-00 00:00:00.000'),
    /date/,
  );
  assert.throws(
    () => normalizeValue(column('sales', 'sale_date'), '2026-02-30 00:00:00.000'),
    /date/,
  );
  assert.throws(
    () => normalizeValue(column('sales', 'sale_date'), '2026-01-01 00:00:00.000001'),
    /date/,
  );
});
test('never silently coerces booleans, integers, enums or required nulls', () => {
  assert.equal(normalizeValue(column('admins', 'is_active'), '0'), false);
  assert.equal(normalizeValue(column('admins', 'is_active'), '1'), true);
  assert.equal(normalizeValue(column('products', 'stock_quantity'), '-2147483648'), '-2147483648');
  assert.throws(() => normalizeValue(column('admins', 'is_active'), '2'), /boolean/);
  assert.throws(
    () => normalizeValue(column('products', 'stock_quantity'), '2147483648'),
    /overflow/,
  );
  assert.throws(() => normalizeValue(column('stock_movements', 'type'), 'UNKNOWN'), /enum/);
  assert.throws(() => normalizeValue(column('sales', 'total_amount'), null), /Null/);
  assert.throws(() => normalizeValue(column('suppliers', 'name'), 'a\u0000b'), /NUL/);
});
test('baseline captures every table, implicit FK index and dependency order', () => {
  assert.equal(tables.length, 17);
  assert.ok(
    tables
      .find((table) => table.name === 'purchase_returns')
      .indexes.some((index) => index.name === 'purchase_returns_purchase_id_fkey'),
  );
  const ordered = insertionOrder(tables);
  for (const table of ordered)
    for (const fk of table.foreignKeys)
      assert.ok(
        ordered.findIndex((item) => item.name === fk.referencedTable) <
          ordered.findIndex((item) => item.name === table.name),
      );
});
test('row reconciliation ignores ordering but detects any record changes', () => {
  const original = [
    ['id', '-1.00', 'Café;\n中文'],
    ['id2', '1.00', null],
  ];
  assert.equal(rowFingerprint(original), rowFingerprint([...original].reverse()));
  assert.notEqual(
    rowFingerprint(original),
    rowFingerprint([['id', '-1.00', 'Cafe;\n中文'], original[1]]),
  );
  assert.notEqual(
    rowFingerprint(original),
    rowFingerprint([original[0], original[0], original[1]]),
  );
});

function suppliedBackupFixture(t) {
  const output = resolve('scripts/output');
  mkdirSync(output, { recursive: true });
  const directory = mkdtempSync(resolve(output, 'migration-supplied-'));
  const source = resolve(directory, 'existing.sql');
  const archive = resolve(directory, 'archive');
  mkdirSync(archive);
  const bytes = Buffer.from(
    "-- Native SQL fixture only\nINSERT INTO `notes` VALUES ('a;b;عربي\\n中文');\n-- Dump completed on 2026-11-05 02:00:01\n",
  );
  writeFileSync(source, bytes);
  t.after(() => {
    assert.ok(directory.startsWith(`${output}\\`) || directory.startsWith(`${output}/`));
    assert.ok(directory.includes('migration-supplied-'));
    rmSync(directory, { recursive: true, force: true });
  });
  return { source, archive, bytes };
}
test('supplied native backup preserves bytes, refuses overwrite and labels independent snapshots', (t) => {
  const fixture = suppliedBackupFixture(t);
  const metadata = copySuppliedMysqlBackup(fixture.source, fixture.archive, {
    sourceIsRemote: true,
  });
  assert.deepEqual(readFileSync(resolve(fixture.archive, 'source-mysql.sql')), fixture.bytes);
  assert.deepEqual(readFileSync(fixture.source), fixture.bytes);
  assert.equal(metadata.sha256, digest(fixture.bytes));
  assert.equal(metadata.role, 'historical-native-backup');
  assert.match(metadata.status, /historical/);
  assert.match(metadata.snapshotRelationship, /independently/);
  assert.match(metadata.restorationStatus, /Not verified/);
  assert.equal(metadata.provenance.dumpCompletedOn, '2026-11-05 02:00:01');
  assert.throws(() => copySuppliedMysqlBackup(fixture.source, fixture.archive), { code: 'EEXIST' });
});
test('supplied native backup rejects empty, incomplete and encoded files before copy', (t) => {
  const fixture = suppliedBackupFixture(t);
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.from('incomplete SQL'),
    Buffer.from([0xff, 0xfe, 0xfd]),
  ]) {
    writeFileSync(fixture.source, bytes);
    assert.throws(
      () => copySuppliedMysqlBackup(fixture.source, fixture.archive),
      /Supplied MySQL backup/,
    );
    assert.equal(existsSync(resolve(fixture.archive, 'source-mysql.sql')), false);
  }
});
test('supplied backup provenance accepts safe B2 metadata and rejects credentials', (t) => {
  const fixture = suppliedBackupFixture(t);
  const sidecar = `${fixture.source}.provenance.json`;
  writeFileSync(sidecar, JSON.stringify({ password: 'must-not-appear' }));
  assert.throws(
    () => copySuppliedMysqlBackup(fixture.source, fixture.archive),
    /unsupported fields/,
  );
  assert.equal(existsSync(resolve(fixture.archive, 'source-mysql.sql')), false);
  const safe = {
    origin: 'Backblaze B2',
    objectName: 'backups/db_backup_2026-11-05_02-00-01.sql.gz.gpg',
    uploadedAt: '2026-11-05T02:01:00Z',
    encryptedSha256: 'a'.repeat(64),
  };
  writeFileSync(sidecar, JSON.stringify(safe));
  const metadata = copySuppliedMysqlBackup(fixture.source, fixture.archive);
  assert.equal(metadata.provenance.origin, safe.origin);
  assert.equal(metadata.provenance.objectName, safe.objectName);
  assert.equal(metadata.provenance.sidecarSha256, digest(readFileSync(sidecar)));
});
test('source-backup export bypasses mysqldump and still requires a canonical source', (t) => {
  const fixture = suppliedBackupFixture(t);
  const destination = resolve(fixture.archive, 'new-export');
  const result = spawnSync(
    process.execPath,
    ['scripts/migrate-postgresql.mjs', 'export', destination, '--source-backup', fixture.source],
    {
      encoding: 'utf8',
      windowsHide: true,
      env: {
        ...process.env,
        SOURCE_MYSQL_URL: 'mysql://fixture@127.0.0.1:1/store_test',
        SOURCE_MYSQL_SSL_CA_FILE: '',
        MYSQLDUMP_BIN: 'this-native-dumper-must-never-run',
      },
    },
  );
  assert.equal(result.status, 1);
  assert.deepEqual(readFileSync(resolve(destination, 'source-mysql.sql')), fixture.bytes);
  assert.equal(existsSync(resolve(destination, 'manifest.json')), false);
  assert.doesNotMatch(result.stderr, /mysqldump is unavailable/);
  assert.match(result.stderr, /Migration operation failed/);
});
test('source-backup flag is rejected outside export or without a filename', (t) => {
  const fixture = suppliedBackupFixture(t);
  for (const args of [
    ['inspect', fixture.archive, '--source-backup', fixture.source],
    ['export', fixture.archive, '--source-backup'],
  ]) {
    const result = spawnSync(process.execPath, ['scripts/migrate-postgresql.mjs', ...args], {
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /Unsupported migration arguments/);
  }
});

function fixtureArchive() {
  mkdirSync(resolve('scripts/output'), { recursive: true });
  const directory = mkdtempSync(resolve('scripts/output/migration-fixture-'));
  const ids = Object.fromEntries(
    tables.map((table, index) => [
      table.name,
      `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    ]),
  );
  const overrides = {
    categories: { name: 'Café;\n中文' },
    products: { sku: 'SKU-Ä ', cost_price: '1.2345', selling_price: '17.28', stock_quantity: '7' },
    purchases: { total_amount: '11.11' },
    purchase_items: { quantity: '9', unit_cost: '1.2345', line_total: '11.11' },
    purchase_returns: { total_amount: '1.23' },
    purchase_return_items: { quantity: '1', unit_cost: '1.2345', line_total: '1.23' },
    sales: { total_amount: '34.56' },
    sale_items: {
      quantity: '2',
      unit_price: '17.28',
      unit_cost_at_sale: '16.6650',
      line_total: '34.56',
      cogs_line_total: '33.33',
    },
    sale_returns: { total_amount: '17.28', cogs_amount: '16.67' },
    sale_return_items: {
      quantity: '1',
      unit_price: '17.28',
      unit_cost_at_sale: '16.6650',
      line_total: '17.28',
      cogs_line_total: '16.67',
    },
    expenses: { amount: '-5.01' },
    stock_movements: { quantity: '7', quantity_after: '7', type: 'OPENING_STOCK' },
    settings: { key: 'fixture-only', value: 'a;\nعربي' },
  };
  const rows = {};
  const manifest = {
    format: 'store-mysql-snapshot-v1',
    mysqlBaselineSha256: digest(readFileSync(baseline)),
    tables: [],
  };
  // Synthetic native schema file marks this as a fixture; no MySQL backup was made.
  const native = Buffer.from(
    `${readFileSync(baseline, 'utf8')}\n-- TEST FIXTURE ONLY: not a production/source backup.\n-- Dump completed on fixture\n`,
  );
  writeFileSync(resolve(directory, 'source-mysql.sql'), native);
  manifest.nativeBackup = {
    file: 'source-mysql.sql',
    sha256: digest(native),
    status: 'Synthetic test fixture only',
  };
  for (const table of tables) {
    const row = table.columns.map((item) => {
      if (Object.hasOwn(overrides[table.name] ?? {}, item.name))
        return normalizeValue(item, overrides[table.name][item.name]);
      const fk = table.foreignKeys.find((key) => key.column === item.name);
      if (fk) return ids[fk.referencedTable];
      if (item.name === 'id') return ids[table.name];
      if (item.nullable) return null;
      if (item.kind === 'datetime') return '2019-10-27 02:30:00.456';
      if (item.kind === 'boolean') return true;
      if (item.kind === 'integer') return '0';
      if (item.kind === 'decimal') return normalizeValue(item, '0');
      if (item.kind === 'enum') return item.values[0];
      return `fixture-${item.name}`;
    });
    rows[table.name] = [row];
    const file = `${table.name}.json`,
      bytes = Buffer.from(`${JSON.stringify([row])}\n`);
    writeFileSync(resolve(directory, file), bytes);
    manifest.tables.push({
      name: table.name,
      columns: table.columns,
      file,
      count: '1',
      rowSha256: rowFingerprint([row]),
      fileSha256: digest(bytes),
    });
  }
  manifest.financial = financialSummary(tables, rows);
  const bytes = Buffer.from(`${JSON.stringify(manifest)}\n`);
  writeFileSync(resolve(directory, 'manifest.json'), bytes);
  writeFileSync(resolve(directory, 'manifest.sha256'), `${digest(bytes)}  manifest.json\n`);
  return directory;
}
function runCli(operation, directory, env) {
  return spawnSync(process.execPath, ['scripts/migrate-postgresql.mjs', operation, directory], {
    encoding: 'utf8',
    env: { ...process.env, ...env },
    windowsHide: true,
    maxBuffer: 4 * 1024 * 1024,
  });
}
test('archive checksum mismatch fails before target connection', () => {
  const directory = fixtureArchive();
  writeFileSync(resolve(directory, 'expenses.json'), 'tampered');
  const result = runCli('import', directory, { TARGET_POSTGRES_URL: '' });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Archive checksum mismatch/);
  assert.doesNotMatch(result.stderr, /TARGET_POSTGRES_URL/);
});
test('remote import cannot run without explicit approval guard', () => {
  const directory = fixtureArchive();
  const result = runCli('import', directory, {
    TARGET_POSTGRES_URL: 'postgresql://fixture:fixture@example.invalid/fixture',
    APPROVED_POSTGRES_INITIAL_IMPORT: '',
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Remote import needs explicit user approval/);
});
test(
  'imports all tables, reconciles every column and refuses a second import',
  { skip: !process.env.MIGRATION_TEST_POSTGRES_URL },
  () => {
    const url = new URL(process.env.MIGRATION_TEST_POSTGRES_URL);
    assert.ok(
      ['127.0.0.1', 'localhost'].includes(url.hostname) && /_test$/.test(url.pathname),
      'Integration test URL must be a disposable local _test database.',
    );
    const directory = fixtureArchive();
    const env = { TARGET_POSTGRES_URL: process.env.MIGRATION_TEST_POSTGRES_URL };
    const imported = runCli('import', directory, env);
    assert.equal(imported.status, 0, imported.stderr);
    const report = JSON.parse(imported.stdout);
    assert.equal(report.tables.length, 17);
    assert.ok(
      report.tables.every(
        (table) =>
          table.sourceCount === '1' && table.targetCount === '1' && table.everyColumnMatches,
      ),
    );
    assert.equal(report.financialMatches, true);
    assert.equal(report.financial.activeInventoryCostExact, '8.6415');
    assert.equal(report.financial.totalExpenses, '-5.01');
    assert.equal(report.financial.ledgerMismatchProducts, 0);
    const verified = runCli('verify', directory, env);
    assert.equal(verified.status, 0, verified.stderr);
    const repeated = runCli('import', directory, env);
    assert.equal(repeated.status, 1);
    assert.match(repeated.stderr, /not empty/);
  },
);
