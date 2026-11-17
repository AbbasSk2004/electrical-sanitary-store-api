#!/usr/bin/env node
/** Read-only source snapshots; atomic import into a reviewed empty PG baseline. */
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  digest,
  copySuppliedMysqlBackup,
  financialSummary,
  insertionOrder,
  mysqlIdentifier,
  normalizeValue,
  parseMysqlBaseline,
  pgIdentifier,
  rowFingerprint,
} from './lib/migration-schema.mjs';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const command = process.argv[2];
const archiveDirectory = process.argv[3] ? resolve(process.argv[3]) : undefined;
let suppliedSourceBackup;
const baselineFile = resolve(
  projectRoot,
  'prisma/mysql-history/migrations/20260916105529_init/migration.sql',
);
const PAGE_SIZE = 500;
const MAX_SNAPSHOT_BYTES = 256 * 1024 * 1024;

function writeJson(file, value) {
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { flag: 'wx', mode: 0o600 });
}
function requiredEnvironment(name) {
  if (!process.env[name])
    throw new Error(`${name} is required. Supply it privately through the environment.`);
  return process.env[name];
}
function sourceSettings() {
  const url = new URL(requiredEnvironment('SOURCE_MYSQL_URL'));
  if (url.protocol !== 'mysql:' || !url.pathname.slice(1))
    throw new Error('SOURCE_MYSQL_URL must name a MySQL database.');
  const local = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
  const caFile = process.env.SOURCE_MYSQL_SSL_CA_FILE;
  if (!local && !caFile)
    throw new Error(
      'SOURCE_MYSQL_SSL_CA_FILE is required for verified TLS to the remote MySQL source.',
    );
  return {
    host: url.hostname,
    port: Number(url.port || 3306),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    caFile,
    ssl: caFile ? { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true } : undefined,
    connectTimeout: 30000,
    dateStrings: true,
    decimalAsNumber: false,
    bigIntAsNumber: false,
    multipleStatements: false,
  };
}
async function openSource() {
  const mariadb = await import('mariadb');
  const { caFile: _caFile, ...settings } = sourceSettings();
  return mariadb.createConnection(settings);
}
async function openTarget() {
  const raw = requiredEnvironment('TARGET_POSTGRES_URL');
  const url = new URL(raw);
  if (!['postgres:', 'postgresql:'].includes(url.protocol) || !url.pathname.slice(1))
    throw new Error('TARGET_POSTGRES_URL must name a PostgreSQL database.');
  const local = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
  const caFile = process.env.TARGET_POSTGRES_SSL_CA_FILE;
  if (!local && !caFile)
    throw new Error(
      'TARGET_POSTGRES_SSL_CA_FILE is required for verified TLS to the remote PostgreSQL target.',
    );
  const { Client } = await import('pg');
  const client = new Client({
    host: url.hostname,
    port: Number(url.port || 5432),
    user: decodeURIComponent(url.username),
    password: decodeURIComponent(url.password),
    database: decodeURIComponent(url.pathname.slice(1)),
    connectionTimeoutMillis: 30000,
    ssl: caFile ? { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true } : false,
    options: '-c timezone=UTC',
  });
  await client.connect();
  return client;
}

function semanticIndexes(indexes) {
  return indexes
    .map(
      (index) =>
        `${index.primary ? 'primary' : index.unique ? 'unique' : 'index'}:${index.columns.join(',')}`,
    )
    .sort();
}
function normalizeDefault(value) {
  if (value === null || value === undefined || String(value).toUpperCase() === 'NULL') return null;
  const text = String(value).replace(/^'|'$/g, '').toLowerCase();
  if (/^-?\d+(?:\.\d+)?$/.test(text)) return text.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, '');
  return text === 'true' ? '1' : text === 'false' ? '0' : text;
}
async function inspectSource(connection, tables) {
  const settings = sourceSettings();
  const [server] = await connection.query(
    'SELECT VERSION() AS version, @@session.time_zone AS timeZone',
  );
  const objects = await connection.query(
    'SELECT TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine, TABLE_COLLATION AS collation, DATA_LENGTH AS dataBytes, INDEX_LENGTH AS indexBytes FROM information_schema.TABLES WHERE TABLE_SCHEMA = ?',
    [settings.database],
  );
  const expectedNames = [...tables.map((table) => table.name), '_prisma_migrations'];
  if (
    objects.some(
      (table) =>
        !expectedNames.includes(table.name) ||
        table.type !== 'BASE TABLE' ||
        table.engine !== 'InnoDB',
    ) ||
    tables.some((table) => !objects.some((item) => item.name === table.name))
  )
    throw new Error(
      'Source has missing/extra tables, views, or nontransactional storage. Review source schema before exporting.',
    );
  const specialObjects = {};
  for (const [kind, sql] of Object.entries({
    triggers:
      'SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ?',
    routines:
      'SELECT ROUTINE_NAME AS name FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ?',
    events: 'SELECT EVENT_NAME AS name FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ?',
  })) {
    const rows = await connection.query(sql, [settings.database]);
    specialObjects[kind] = rows.map((row) => row.name);
    if (rows.length)
      throw new Error(`Source ${kind} need a reviewed PostgreSQL equivalent before migration.`);
  }
  const checks = await connection.query(
    "SELECT CONSTRAINT_NAME AS name FROM information_schema.TABLE_CONSTRAINTS WHERE TABLE_SCHEMA=? AND CONSTRAINT_TYPE='CHECK'",
    [settings.database],
  );
  if (checks.length)
    throw new Error(
      'Source check constraints need a reviewed PostgreSQL equivalent before migration.',
    );
  const result = [];
  for (const table of tables) {
    const object = objects.find((item) => item.name === table.name);
    if (object.collation !== 'utf8mb4_unicode_ci')
      throw new Error(`Unexpected source collation on ${table.name}; review comparison semantics.`);
    const columns = await connection.query(
      'SELECT COLUMN_NAME AS name, COLUMN_TYPE AS type, IS_NULLABLE AS nullable, COLUMN_DEFAULT AS defaultValue, EXTRA AS extra, GENERATION_EXPRESSION AS `generated`, COLLATION_NAME AS collation FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY ORDINAL_POSITION',
      [settings.database, table.name],
    );
    if (columns.length !== table.columns.length)
      throw new Error(`Source column drift on ${table.name}.`);
    for (let i = 0; i < columns.length; i++) {
      const actual = columns[i],
        expected = table.columns[i];
      const expectedType =
        expected.kind === 'boolean'
          ? 'tinyint(1)'
          : expected.kind === 'integer'
            ? 'int'
            : expected.type;
      const actualType = actual.type
        .toLowerCase()
        .replace(/\s/g, '')
        .replace(/^int\(11\)$/, 'int');
      if (
        actual.name !== expected.name ||
        actualType !== expectedType ||
        (actual.nullable === 'YES') !== expected.nullable ||
        normalizeDefault(actual.defaultValue) !== normalizeDefault(expected.default) ||
        actual.generated ||
        /auto_increment|unsigned/i.test(actual.extra) ||
        (actual.collation && actual.collation !== 'utf8mb4_unicode_ci')
      )
        throw new Error(
          `Source column drift on ${table.name}.${expected.name}; no silent conversion is allowed.`,
        );
    }
    const sourceIndexes = await connection.query(
      'SELECT INDEX_NAME AS name, NON_UNIQUE AS nonUnique, COLUMN_NAME AS columnName, SEQ_IN_INDEX AS ordinal, SUB_PART AS prefix, INDEX_TYPE AS indexType FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ? ORDER BY INDEX_NAME, SEQ_IN_INDEX',
      [settings.database, table.name],
    );
    const grouped = new Map();
    for (const index of sourceIndexes) {
      if (index.prefix || index.indexType !== 'BTREE' || !index.columnName)
        throw new Error(`Unsupported source index on ${table.name}.`);
      if (!grouped.has(index.name))
        grouped.set(index.name, {
          name: index.name,
          unique: Number(index.nonUnique) === 0,
          primary: index.name === 'PRIMARY',
          columns: [],
        });
      grouped.get(index.name).columns.push(index.columnName);
    }
    if (
      JSON.stringify(semanticIndexes([...grouped.values()])) !==
      JSON.stringify(semanticIndexes(table.indexes))
    )
      throw new Error(`Source index drift on ${table.name}.`);
    const fks = await connection.query(
      'SELECT k.CONSTRAINT_NAME AS name, k.COLUMN_NAME AS columnName, k.REFERENCED_TABLE_NAME AS referencedTable, k.REFERENCED_COLUMN_NAME AS referencedColumn, r.DELETE_RULE AS deleteRule, r.UPDATE_RULE AS updateRule FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA=k.CONSTRAINT_SCHEMA AND r.CONSTRAINT_NAME=k.CONSTRAINT_NAME AND r.TABLE_NAME=k.TABLE_NAME WHERE k.TABLE_SCHEMA=? AND k.TABLE_NAME=? AND k.REFERENCED_TABLE_NAME IS NOT NULL',
      [settings.database, table.name],
    );
    const normalizedFks = fks
      .map((fk) => ({
        name: fk.name,
        column: fk.columnName,
        referencedTable: fk.referencedTable,
        referencedColumn: fk.referencedColumn,
        deleteRule: fk.deleteRule === 'NO ACTION' ? 'RESTRICT' : fk.deleteRule,
        updateRule: fk.updateRule === 'NO ACTION' ? 'RESTRICT' : fk.updateRule,
      }))
      .sort((a, b) => a.name.localeCompare(b.name));
    if (
      JSON.stringify(normalizedFks) !==
      JSON.stringify([...table.foreignKeys].sort((a, b) => a.name.localeCompare(b.name)))
    )
      throw new Error(`Source foreign-key drift on ${table.name}.`);
    for (const fk of table.foreignKeys) {
      const [orphan] = await connection.query(
        `SELECT CAST(COUNT(*) AS CHAR) AS count FROM ${mysqlIdentifier(table.name)} child LEFT JOIN ${mysqlIdentifier(fk.referencedTable)} parent ON child.${mysqlIdentifier(fk.column)}=parent.${mysqlIdentifier(fk.referencedColumn)} WHERE child.${mysqlIdentifier(fk.column)} IS NOT NULL AND parent.${mysqlIdentifier(fk.referencedColumn)} IS NULL`,
      );
      if (orphan.count !== '0')
        throw new Error(`Source orphaned foreign key ${fk.name}; manual correction required.`);
    }
    const [count] = await connection.query(
      `SELECT CAST(COUNT(*) AS CHAR) AS count FROM ${mysqlIdentifier(table.name)}`,
    );
    result.push({
      table: table.name,
      count: count.count,
      dataBytes: String(object.dataBytes),
      indexBytes: String(object.indexBytes),
      collation: object.collation,
      columns,
      indexes: [...grouped.values()],
      foreignKeys: normalizedFks,
    });
  }
  return {
    serverVersion: server.version,
    sessionTimeZone: server.timeZone,
    specialObjects,
    tables: result,
  };
}

async function readSourceRows(connection, table) {
  const columns = table.columns.map((column) =>
    column.kind === 'datetime'
      ? `DATE_FORMAT(${mysqlIdentifier(column.name)}, '%Y-%m-%d %H:%i:%s.%f') AS ${mysqlIdentifier(column.name)}`
      : `CAST(${mysqlIdentifier(column.name)} AS CHAR CHARACTER SET utf8mb4) AS ${mysqlIdentifier(column.name)}`,
  );
  const primary = table.indexes.find((index) => index.primary).columns[0];
  const rows = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await connection.query(
      `SELECT ${columns.join(',')} FROM ${mysqlIdentifier(table.name)} ORDER BY ${mysqlIdentifier(primary)} COLLATE utf8mb4_bin LIMIT ${PAGE_SIZE} OFFSET ${offset}`,
    );
    for (const item of page)
      rows.push(
        table.columns.map((column) =>
          normalizeValue(
            column,
            column.kind === 'datetime' && item[column.name] !== null
              ? item[column.name].slice(0, -3)
              : item[column.name],
          ),
        ),
      );
    if (Buffer.byteLength(JSON.stringify(rows)) > MAX_SNAPSHOT_BYTES)
      throw new Error(
        'Snapshot exceeds the conservative memory limit; review a streaming migration before continuing.',
      );
    if (page.length < PAGE_SIZE) break;
  }
  return rows;
}
function nativeSourceBackup(directory) {
  const settings = sourceSettings();
  if (suppliedSourceBackup)
    return copySuppliedMysqlBackup(suppliedSourceBackup, directory, {
      sourceIsRemote: !['127.0.0.1', 'localhost', '::1', '[::1]'].includes(settings.host),
    });
  const executable =
    process.env.MYSQLDUMP_BIN ??
    (process.platform === 'win32' && existsSync('C:/xampp/mysql/bin/mysqldump.exe')
      ? 'C:/xampp/mysql/bin/mysqldump.exe'
      : 'mysqldump');
  const version = spawnSync(executable, ['--version'], { encoding: 'utf8', windowsHide: true });
  if (version.status !== 0)
    throw new Error(
      'mysqldump is unavailable; set MYSQLDUMP_BIN. No source export will proceed without a native backup.',
    );
  const file = resolve(directory, 'source-mysql.sql');
  const args = [
    `--host=${settings.host}`,
    `--port=${settings.port}`,
    `--user=${settings.user}`,
    '--single-transaction',
    '--quick',
    '--skip-lock-tables',
    '--default-character-set=utf8mb4',
    '--routines',
    '--triggers',
    '--events',
    `--result-file=${file}`,
  ];
  if (settings.caFile) {
    args.push(`--ssl-ca=${settings.caFile}`);
    args.push(
      /mariadb/i.test(version.stdout) ? '--ssl-verify-server-cert' : '--ssl-mode=VERIFY_IDENTITY',
    );
  }
  args.push(settings.database);
  const result = spawnSync(executable, args, {
    encoding: 'utf8',
    windowsHide: true,
    env: { ...process.env, MYSQL_PWD: settings.password },
    maxBuffer: 1024 * 1024,
  });
  if (result.status !== 0)
    throw new Error(
      'Native MySQL backup failed. Diagnostic output is suppressed to protect source records and credentials.',
    );
  const contents = readFileSync(file);
  if (!contents.length || !contents.toString('utf8').includes('-- Dump completed on'))
    throw new Error('Native MySQL backup is incomplete/unreadable.');
  return {
    file: basename(file),
    bytes: contents.length,
    sha256: digest(contents),
    nativeClient: version.stdout.trim(),
    status: 'Readable; restoration still needs a disposable MySQL test',
  };
}

async function exportSource(tables) {
  if (!archiveDirectory)
    throw new Error('export requires a new private archive directory argument.');
  if (existsSync(archiveDirectory))
    throw new Error(
      'Archive directory already exists; refusing to overwrite historical source backups.',
    );
  mkdirSync(archiveDirectory, { recursive: true, mode: 0o700 });
  const startedAt = new Date().toISOString();
  const nativeBackup = nativeSourceBackup(archiveDirectory);
  const connection = await openSource();
  try {
    await connection.query("SET SESSION time_zone = '+00:00'");
    await connection.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
    const inspection = await inspectSource(connection, tables);
    const manifest = {
      format: 'store-mysql-snapshot-v1',
      startedAt,
      snapshotAt: new Date().toISOString(),
      mysqlBaselineSha256: digest(readFileSync(baselineFile)),
      nativeBackup,
      inspection,
      tables: [],
      sourceMigrationLedger: undefined,
      financial: undefined,
    };
    const allRows = {};
    for (const table of tables) {
      const rows = await readSourceRows(connection, table);
      allRows[table.name] = rows;
      const fileName = `${table.name}.json`;
      writeJson(resolve(archiveDirectory, fileName), rows);
      manifest.tables.push({
        name: table.name,
        columns: table.columns,
        file: fileName,
        count: String(rows.length),
        rowSha256: rowFingerprint(rows),
        fileSha256: digest(readFileSync(resolve(archiveDirectory, fileName))),
      });
    }
    const ledgerPresent = await connection.query(
      'SELECT COUNT(*) AS count FROM information_schema.TABLES WHERE TABLE_SCHEMA=? AND TABLE_NAME=?',
      [sourceSettings().database, '_prisma_migrations'],
    );
    if (Number(ledgerPresent[0].count)) {
      const ledger = await connection.query('SELECT * FROM `_prisma_migrations` ORDER BY `id`');
      writeJson(resolve(archiveDirectory, 'mysql-migration-ledger.json'), [...ledger]);
      manifest.sourceMigrationLedger = {
        file: 'mysql-migration-ledger.json',
        count: String(ledger.length),
        sha256: digest(readFileSync(resolve(archiveDirectory, 'mysql-migration-ledger.json'))),
        status: 'Archived separately; not applied to the PostgreSQL migration ledger',
      };
    }
    manifest.financial = financialSummary(tables, allRows);
    const afterSchema = await inspectSource(connection, tables);
    if (
      JSON.stringify(
        afterSchema.tables.map((table) => ({ ...table, dataBytes: '', indexBytes: '' })),
      ) !==
      JSON.stringify(
        inspection.tables.map((table) => ({ ...table, dataBytes: '', indexBytes: '' })),
      )
    )
      throw new Error(
        'Schema changed during snapshot; archive is incomplete and must not be imported.',
      );
    await connection.rollback();
    manifest.completedAt = new Date().toISOString();
    writeJson(resolve(archiveDirectory, 'manifest.json'), manifest);
    writeFileSync(
      resolve(archiveDirectory, 'manifest.sha256'),
      `${digest(readFileSync(resolve(archiveDirectory, 'manifest.json')))}  manifest.json\n`,
      { flag: 'wx', mode: 0o600 },
    );
    console.log(
      JSON.stringify(
        {
          status: 'Completed',
          operation: 'source-export',
          archiveDirectory,
          tables: manifest.tables.map(({ name, count, rowSha256 }) => ({ name, count, rowSha256 })),
          financial: manifest.financial,
          nativeBackup: manifest.nativeBackup.status,
        },
        null,
        2,
      ),
    );
  } finally {
    await connection.end();
  }
}

function loadArchive(tables) {
  if (!archiveDirectory)
    throw new Error('import/verify requires an existing source archive directory argument.');
  const manifestFile = resolve(archiveDirectory, 'manifest.json');
  const manifestBytes = readFileSync(manifestFile);
  const checksum = readFileSync(resolve(archiveDirectory, 'manifest.sha256'), 'utf8').split(
    /\s/,
  )[0];
  if (digest(manifestBytes) !== checksum) throw new Error('Source manifest checksum mismatch.');
  const manifest = JSON.parse(manifestBytes);
  if (
    manifest.format !== 'store-mysql-snapshot-v1' ||
    manifest.mysqlBaselineSha256 !== digest(readFileSync(baselineFile)) ||
    JSON.stringify(manifest.tables.map((table) => table.name)) !==
      JSON.stringify(tables.map((table) => table.name))
  )
    throw new Error('Archive baseline/format/table mismatch.');
  if (
    manifest.nativeBackup.file !== 'source-mysql.sql' ||
    digest(readFileSync(resolve(archiveDirectory, 'source-mysql.sql'))) !==
      manifest.nativeBackup.sha256
  )
    throw new Error('Native MySQL backup checksum mismatch.');
  const rows = {};
  for (const table of tables) {
    const metadata = manifest.tables.find((item) => item.name === table.name);
    if (
      metadata.file !== `${table.name}.json` ||
      JSON.stringify(metadata.columns) !== JSON.stringify(table.columns)
    )
      throw new Error(`Archive metadata mismatch on ${table.name}.`);
    const bytes = readFileSync(resolve(archiveDirectory, metadata.file));
    if (digest(bytes) !== metadata.fileSha256)
      throw new Error(`Archive checksum mismatch on ${table.name}.`);
    const data = JSON.parse(bytes);
    if (
      !Array.isArray(data) ||
      String(data.length) !== metadata.count ||
      data.some((row) => !Array.isArray(row) || row.length !== table.columns.length)
    )
      throw new Error(`Archive row shape/count mismatch on ${table.name}.`);
    rows[table.name] = data.map((row) =>
      row.map((value, index) => normalizeValue(table.columns[index], value)),
    );
    if (rowFingerprint(rows[table.name]) !== metadata.rowSha256)
      throw new Error(`Archive record fingerprint mismatch on ${table.name}.`);
  }
  if (JSON.stringify(financialSummary(tables, rows)) !== JSON.stringify(manifest.financial))
    throw new Error('Source archive financial reconciliation mismatch.');
  return { manifest, rows };
}

async function inspectTarget(client, tables, { requireEmpty = false } = {}) {
  const {
    rows: [server],
  } = await client.query("SELECT current_setting('server_version_num')::integer AS version");
  if (server.version < 180000)
    throw new Error(
      'Target PostgreSQL 18 or newer is required for the reviewed collation/search behavior.',
    );
  const { rows: enumValues } = await client.query(
    "SELECT e.enumlabel AS label FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname='public' AND t.typname='StockMovementType' ORDER BY e.enumsortorder",
  );
  const expectedEnum = tables
    .flatMap((table) => table.columns)
    .find((column) => column.kind === 'enum').values;
  if (JSON.stringify(enumValues.map((row) => row.label)) !== JSON.stringify(expectedEnum))
    throw new Error('Target stock movement enum differs from the source baseline.');
  const { rows: existing } = await client.query(
    "SELECT table_name AS name FROM information_schema.tables WHERE table_schema='public' AND table_type='BASE TABLE' ORDER BY table_name",
  );
  if (
    existing.some(
      (item) => !['_prisma_migrations', ...tables.map((table) => table.name)].includes(item.name),
    ) ||
    tables.some((table) => !existing.some((item) => item.name === table.name))
  )
    throw new Error(
      'Target baseline has missing/extra tables. Apply the reviewed PostgreSQL baseline to a new empty target first.',
    );
  const { rows: views } = await client.query(
    "SELECT table_name FROM information_schema.views WHERE table_schema='public'",
  );
  const { rows: triggers } = await client.query(
    "SELECT trigger_name FROM information_schema.triggers WHERE trigger_schema='public'",
  );
  if (views.length || triggers.length)
    throw new Error('Target custom views/triggers require review.');
  const { rows: invalidIndexes } = await client.query(
    "SELECT t.relname FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='public' AND (NOT i.indisvalid OR NOT i.indisready)",
  );
  const { rows: invalidConstraints } = await client.query(
    "SELECT conname FROM pg_constraint c JOIN pg_namespace n ON n.oid=c.connamespace WHERE n.nspname='public' AND NOT c.convalidated",
  );
  if (invalidIndexes.length || invalidConstraints.length)
    throw new Error('Target invalid indexes or unvalidated constraints require review.');
  for (const table of tables) {
    const { rows: columns } = await client.query(
      'SELECT column_name AS name, data_type AS type, udt_name AS udt, is_nullable AS nullable, numeric_precision AS precision, numeric_scale AS scale, datetime_precision AS "datePrecision", character_maximum_length AS "maxLength" FROM information_schema.columns WHERE table_schema=\'public\' AND table_name=$1 ORDER BY ordinal_position',
      [table.name],
    );
    if (columns.length !== table.columns.length)
      throw new Error(`Target column drift on ${table.name}.`);
    for (let i = 0; i < columns.length; i++) {
      const actual = columns[i],
        expected = table.columns[i];
      let compatible =
        actual.name === expected.name && (actual.nullable === 'YES') === expected.nullable;
      if (expected.kind === 'decimal')
        compatible &&=
          actual.type === 'numeric' &&
          actual.precision === expected.precision &&
          actual.scale === expected.scale;
      else if (expected.kind === 'datetime')
        compatible &&= actual.type === 'timestamp without time zone' && actual.datePrecision === 3;
      else if (expected.kind === 'boolean') compatible &&= actual.type === 'boolean';
      else if (expected.kind === 'integer') compatible &&= actual.type === 'integer';
      else if (expected.kind === 'enum') compatible &&= actual.udt === 'StockMovementType';
      else
        compatible &&=
          actual.type === 'text' ||
          (actual.type === 'character varying' &&
            actual.maxLength >= Number(expected.type.match(/\d+/)?.[0] ?? 0));
      if (!compatible)
        throw new Error(`Target incompatible column ${table.name}.${expected.name}.`);
    }
    const { rows: collations } = await client.query(
      "SELECT a.attname AS name, c.collname AS collation, c.collprovider AS provider, c.collisdeterministic AS deterministic, c.colllocale AS locale FROM pg_attribute a JOIN pg_class t ON t.oid=a.attrelid JOIN pg_namespace n ON n.oid=t.relnamespace JOIN pg_collation c ON c.oid=a.attcollation WHERE n.nspname='public' AND t.relname=$1 AND a.attnum>0 AND NOT a.attisdropped",
      [table.name],
    );
    for (const column of table.columns.filter((item) => item.kind === 'string')) {
      const collation = collations.find((item) => item.name === column.name);
      if (
        !collation ||
        collation.collation !== 'mysql_unicode_ci' ||
        collation.provider !== 'i' ||
        collation.deterministic !== false ||
        collation.locale !== 'und-u-ks-level1'
      )
        throw new Error(`Target comparison collation differs on ${table.name}.${column.name}.`);
    }
    const { rows: indexes } = await client.query(
      'SELECT i.indexrelid::regclass::text AS name, i.indisunique AS "unique", i.indisprimary AS "primary", array_agg(a.attname::text ORDER BY key.ordinal) AS columns FROM pg_index i JOIN pg_class t ON t.oid=i.indrelid JOIN pg_namespace n ON n.oid=t.relnamespace JOIN LATERAL unnest(i.indkey) WITH ORDINALITY key(attnum, ordinal) ON true JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=key.attnum WHERE n.nspname=\'public\' AND t.relname=$1 AND key.ordinal<=i.indnkeyatts GROUP BY i.indexrelid, i.indisunique, i.indisprimary',
      [table.name],
    );
    for (const expected of semanticIndexes(table.indexes))
      if (!semanticIndexes(indexes).includes(expected))
        throw new Error(`Target missing source index on ${table.name}.`);
    const { rows: fks } = await client.query(
      'SELECT tc.constraint_name AS name, kcu.column_name AS "column", ccu.table_name AS "referencedTable", ccu.column_name AS "referencedColumn", rc.delete_rule AS "deleteRule", rc.update_rule AS "updateRule" FROM information_schema.table_constraints tc JOIN information_schema.key_column_usage kcu ON kcu.constraint_schema=tc.constraint_schema AND kcu.constraint_name=tc.constraint_name JOIN information_schema.constraint_column_usage ccu ON ccu.constraint_schema=tc.constraint_schema AND ccu.constraint_name=tc.constraint_name JOIN information_schema.referential_constraints rc ON rc.constraint_schema=tc.constraint_schema AND rc.constraint_name=tc.constraint_name WHERE tc.table_schema=\'public\' AND tc.table_name=$1 AND tc.constraint_type=\'FOREIGN KEY\'',
      [table.name],
    );
    if (
      JSON.stringify(fks.sort((a, b) => a.name.localeCompare(b.name))) !==
      JSON.stringify([...table.foreignKeys].sort((a, b) => a.name.localeCompare(b.name)))
    )
      throw new Error(`Target foreign-key drift on ${table.name}.`);
    const {
      rows: [count],
    } = await client.query(
      `SELECT COUNT(*)::text AS count FROM public.${pgIdentifier(table.name)}`,
    );
    if (requireEmpty && count.count !== '0')
      throw new Error(`Target ${table.name} is not empty; refusing import.`);
  }
  const { rows: sequences } = await client.query(
    "SELECT sequence_name FROM information_schema.sequences WHERE sequence_schema='public'",
  );
  if (sequences.length)
    throw new Error(
      'Unexpected target sequences; current model uses UUID string primary keys. Review sequence ownership and next values before migrating.',
    );
}

async function readTargetRows(client, table) {
  const columns = table.columns.map((column) =>
    column.kind === 'datetime'
      ? `to_char(${pgIdentifier(column.name)}, 'YYYY-MM-DD HH24:MI:SS.MS') AS ${pgIdentifier(column.name)}`
      : column.kind === 'boolean'
        ? pgIdentifier(column.name)
        : `${pgIdentifier(column.name)}::text AS ${pgIdentifier(column.name)}`,
  );
  const { rows } = await client.query(
    `SELECT ${columns.join(',')} FROM public.${pgIdentifier(table.name)}`,
  );
  return rows.map((row) => table.columns.map((column) => normalizeValue(column, row[column.name])));
}
async function verifyTarget(client, tables, archive) {
  await inspectTarget(client, tables);
  const results = [];
  const actualRows = {};
  for (const table of tables) {
    actualRows[table.name] = await readTargetRows(client, table);
    const source = archive.manifest.tables.find((item) => item.name === table.name);
    const actualFingerprint = rowFingerprint(actualRows[table.name]);
    if (
      String(actualRows[table.name].length) !== source.count ||
      actualFingerprint !== source.rowSha256
    )
      throw new Error(
        `Record reconciliation failed on ${table.name}; no failed records are ignored.`,
      );
    for (const fk of table.foreignKeys) {
      const {
        rows: [orphans],
      } = await client.query(
        `SELECT COUNT(*)::text AS count FROM public.${pgIdentifier(table.name)} child LEFT JOIN public.${pgIdentifier(fk.referencedTable)} parent ON child.${pgIdentifier(fk.column)}=parent.${pgIdentifier(fk.referencedColumn)} WHERE child.${pgIdentifier(fk.column)} IS NOT NULL AND parent.${pgIdentifier(fk.referencedColumn)} IS NULL`,
      );
      if (orphans.count !== '0') throw new Error(`Target orphaned foreign key ${fk.name}.`);
    }
    results.push({
      table: table.name,
      sourceCount: source.count,
      targetCount: String(actualRows[table.name].length),
      everyColumnMatches: true,
      rowSha256: actualFingerprint,
    });
  }
  const financial = financialSummary(tables, actualRows);
  if (JSON.stringify(financial) !== JSON.stringify(archive.manifest.financial))
    throw new Error('Financial reconciliation failed.');
  return {
    status: 'Completed',
    operation: 'migration-verification',
    verifiedAt: new Date().toISOString(),
    tables: results,
    financial,
    financialMatches: true,
    foreignKeys: 'No orphaned references; source actions preserved',
    sequences: 'Not applicable: all model primary keys are strings',
    mysqlBackup: 'Intact; retirement requires explicit approval',
    historicalReports:
      'Daily source/target totals match; application report smoke tests still required',
    cutover: 'Pending Production Approval',
  };
}

async function importArchive(tables, archive) {
  const url = new URL(requiredEnvironment('TARGET_POSTGRES_URL'));
  const local = ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(url.hostname);
  if (!local && process.env.APPROVED_POSTGRES_INITIAL_IMPORT !== 'yes')
    throw new Error(
      'Remote import needs explicit user approval. After approval, set APPROVED_POSTGRES_INITIAL_IMPORT=yes for this one operation.',
    );
  if (local && !/_test$/.test(url.pathname))
    throw new Error('Local imports must name a disposable database ending _test.');
  const client = await openTarget();
  try {
    await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
    // Block every application table against concurrent writes for the whole import.
    await client.query(
      `LOCK TABLE ${tables.map((table) => `public.${pgIdentifier(table.name)}`).join(',')} IN ACCESS EXCLUSIVE MODE`,
    );
    await inspectTarget(client, tables, { requireEmpty: true });
    for (const table of insertionOrder(tables)) {
      const columnNames = table.columns.map((column) => pgIdentifier(column.name)).join(',');
      for (let offset = 0; offset < archive.rows[table.name].length; offset += PAGE_SIZE) {
        const page = archive.rows[table.name].slice(offset, offset + PAGE_SIZE);
        const parameters = page.flat();
        const placeholders = page
          .map(
            (row, rowIndex) =>
              `(${row.map((_, columnIndex) => `$${rowIndex * table.columns.length + columnIndex + 1}`).join(',')})`,
          )
          .join(',');
        await client.query(
          `INSERT INTO public.${pgIdentifier(table.name)} (${columnNames}) VALUES ${placeholders}`,
          parameters,
        );
      }
    }
    const report = await verifyTarget(client, tables, archive);
    await client.query('COMMIT');
    const reportFile = resolve(
      archiveDirectory,
      `verification-${new Date().toISOString().replace(/[:.]/g, '-')}.json`,
    );
    writeJson(reportFile, report);
    console.log(JSON.stringify({ ...report, reportFile }, null, 2));
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

async function main() {
  if (!['inspect', 'export', 'import', 'verify'].includes(command)) {
    console.log(
      'Usage: node scripts/migrate-postgresql.mjs inspect | export <new-private-directory> [--source-backup <readable.sql>] | import <archive-directory> | verify <archive-directory>',
    );
    return;
  }
  const extra = process.argv.slice(4);
  if (extra.length) {
    if (command !== 'export' || extra.length !== 2 || extra[0] !== '--source-backup' || !extra[1])
      throw new Error(
        'Unsupported migration arguments. Only export accepts --source-backup <readable.sql>.',
      );
    suppliedSourceBackup = resolve(extra[1]);
  }
  const tables = parseMysqlBaseline(baselineFile);
  if (command === 'inspect') {
    const connection = await openSource();
    try {
      await connection.query("SET SESSION time_zone = '+00:00'");
      await connection.query('SET SESSION TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.query('START TRANSACTION WITH CONSISTENT SNAPSHOT, READ ONLY');
      console.log(
        JSON.stringify(
          {
            status: 'Completed',
            operation: 'source-inspection',
            ...(await inspectSource(connection, tables)),
          },
          null,
          2,
        ),
      );
      await connection.rollback();
    } finally {
      await connection.end();
    }
  } else if (command === 'export') await exportSource(tables);
  else {
    const archive = loadArchive(tables);
    if (command === 'import') await importArchive(tables, archive);
    else {
      const client = await openTarget();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        const report = await verifyTarget(client, tables, archive);
        await client.query('ROLLBACK');
        console.log(JSON.stringify(report, null, 2));
      } finally {
        await client.end();
      }
    }
  }
}
main().catch((error) => {
  // Driver messages may contain SQL values, connection strings or passwords.
  const known =
    error instanceof Error &&
    /^(SOURCE_|TARGET_|APPROVED_|Remote import|Local imports|export requires|Archive |Source |Supplied |Target |Record |Financial |Native |mysqldump|Unexpected |Unsupported |Invalid|Null |Integer |Unrecognized |The archived|No baseline|Cyclic|Snapshot|import\/verify)/.test(
      error.message,
    );
  const code =
    typeof error?.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(error.code)
      ? ` Diagnostic code: ${error.code}.`
      : '';
  console.error(
    known
      ? error.message
      : `Migration operation failed.${code} Sensitive driver diagnostics are suppressed; no source records were modified.`,
  );
  process.exitCode = 1;
});
