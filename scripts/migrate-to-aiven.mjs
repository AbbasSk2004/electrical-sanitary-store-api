#!/usr/bin/env node
/**
 * XAMPP (MariaDB) → Aiven (MySQL) migration.
 *
 * Source: local XAMPP MySQL (READ-ONLY)
 * Target: Aiven MySQL `store_db`
 *
 * Approach:
 *   1. mysqldump source → temp SQL
 *   2. Filter out UNLOCK/LOCK TABLES (not supported by mysql2)
 *   3. Split into CREATE and INSERT statements
 *   4. Sort INSERTs by table dependency order
 *   5. Execute creates (FK off), then inserts (FK on)
 *   6. Verify row counts
 */

import { execSync } from 'node:child_process';
import { readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(projectRoot);

// Parse .env manually
function loadEnv() {
  const lines = readFileSync(resolve(projectRoot, '.env'), 'utf8').split('\n');
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    process.env[key] = value;
  }
}
loadEnv();

const MYSQLDUMP = String.raw`C:\xampp\mysql\bin\mysqldump.exe`;
const DUMP_FILE = resolve(projectRoot, '.migration_dump.sql');

const SOURCE = { host: '127.0.0.1', port: 3306, user: 'root', password: '', database: 'store_db' };
const TARGET = {
  host: process.env.AIVEN_DB_HOST,
  port: Number(process.env.AIVEN_DB_PORT),
  user: process.env.AIVEN_DB_USER,
  password: process.env.AIVEN_DB_PASSWORD,
  database: process.env.AIVEN_DB_NAME,
  connectTimeout: 30000,
};

function log(label, value) {
  console.log(`  ${label.padEnd(38)} ${value}`);
}

// ── Step 1: Dump ────────────────────────────────────────────────────────────

console.log('\n── Step 1: Dumping source (XAMPP MariaDB) ──────────────────────────────');
let dumpContent;
try {
  const result = execSync(
    `"${MYSQLDUMP}" -u "${SOURCE.user}"` +
      (SOURCE.password ? ` -p"${SOURCE.password}"` : '') +
      ' --single-transaction --quick --lock-tables=false' +
      ' --default-character-set=utf8mb4' +
      ' --routines --triggers --events' +
      ` "${SOURCE.database}"`,
    { encoding: 'utf8', maxBuffer: 50 * 1024 * 1024 },
  );
  dumpContent = result;
  writeFileSync(DUMP_FILE, result, 'utf8');
  log('Dump size', `${(Buffer.byteLength(result) / 1024).toFixed(1)} KB`);
  console.log('  ✓ Source dump complete');
} catch (err) {
  console.error('  ✗ mysqldump failed:', err.message);
  process.exit(1);
}

// ── Step 2: Parse & categorise ──────────────────────────────────────────────

console.log('\n── Step 2: Parsing dump ────────────────────────────────────────────────');

const rawStatements = dumpContent
  .split(';')
  .map(s => s.trim())
  .filter(s => s.length > 0);

const createStmts = [];
const insertByTable = {};  // tableName → [stmts]
let pragmas = 0;

for (const seg of rawStatements) {
  const stmt = seg.endsWith(';') ? seg : seg + ';';
  const t = stmt.trimStart();

  // Skip Prisma migration table
  if (/_prisma_migrations/i.test(t)) { pragmas++; continue; }

  // Skip charset / time-zone / sql-mode pragmas
  if (/^\/\*!40101 SET|^\/\*!40103 SET|^\/\*40014 SET|^\/\*!40111 SET/.test(t)) { pragmas++; continue; }

  // Skip LOCK/UNLOCK TABLES
  if (/^(LOCK|UNLOCK) TABLES/i.test(t)) { pragmas++; continue; }

  if (/^CREATE TABLE/i.test(t)) {
    createStmts.push(stmt);
  } else if (/^INSERT INTO/i.test(t)) {
    // Extract table name: INSERT INTO `table_name` VALUES ...
    const match = t.match(/^INSERT INTO [`"']?([a-zA-Z_][a-zA-Z0-9_]*)[`"']?\s/i);
    if (match) {
      const tableName = match[1];
      if (!insertByTable[tableName]) insertByTable[tableName] = [];
      insertByTable[tableName].push(stmt);
    }
  }
}

// Dependency order for INSERTs (parents before children)
const INSERT_ORDER = [
  'admins',
  'categories',
  'expense_categories',
  'products',
  'suppliers',
  'settings',
  'product_images',
  'purchases',
  'sales',
  'stock_movements',
  'purchase_items',
  'sale_items',
  'purchase_returns',
  'sale_returns',
  'purchase_return_items',
  'sale_return_items',
  'expenses',
];

const orderedInsertStmts = [];
for (const tbl of INSERT_ORDER) {
  if (insertByTable[tbl]) orderedInsertStmts.push(...insertByTable[tbl]);
}
// Any tables not in the explicit order (shouldn't happen, but be safe)
for (const tbl of Object.keys(insertByTable)) {
  if (!INSERT_ORDER.includes(tbl)) {
    orderedInsertStmts.push(...insertByTable[tbl]);
  }
}

const totalInserts = orderedInsertStmts.length;
console.log(`  CREATE statements: ${createStmts.length}`);
console.log(`  INSERT statements: ${totalInserts} (${Object.keys(insertByTable).length} tables)`);
console.log(`  Skipped pragmas:   ${pragmas}`);

// ── Step 3: Connect to Aiven ────────────────────────────────────────────────

console.log('\n── Step 3: Connecting to Aiven ─────────────────────────────────────────');
let conn;
try {
  conn = await mysql.createConnection(TARGET);
  const [ver] = await conn.execute('SELECT VERSION() AS version');
  log('Aiven version', ver[0].version);
  console.log('  ✓ Connected');
} catch (err) {
  console.error('  ✗ Aiven connection failed:', err.message);
  process.exit(1);
}

// ── Step 4: Clear target ────────────────────────────────────────────────────

console.log('\n── Step 4: Inspecting target ───────────────────────────────────────────');
try {
  const [existing] = await conn.execute(
    "SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = 'store_db' ORDER BY TABLE_NAME"
  );
  if (existing.length > 0) {
    console.log(`  ⚠ Target has ${existing.length} table(s), clearing...`);
    await conn.execute('SET FOREIGN_KEY_CHECKS = 0');
    for (const { TABLE_NAME } of existing) {
      if (TABLE_NAME !== '_prisma_migrations') {
        await conn.execute(`DROP TABLE IF EXISTS \`${TABLE_NAME}\``);
      }
    }
    await conn.execute('SET FOREIGN_KEY_CHECKS = 1');
    console.log('  ✓ Target cleared');
  } else {
    console.log('  ✓ Target is empty — safe to import');
  }
} catch (err) {
  console.error('  ⚠ Target inspection warning:', err.message);
}

// ── Step 5: CREATE tables (FK checks off) ──────────────────────────────────

console.log('\n── Step 5: Creating tables ─────────────────────────────────────────────');
await conn.execute('SET FOREIGN_KEY_CHECKS = 0');

let createOk = 0, createFail = 0;
const createErrors = [];
for (let i = 0; i < createStmts.length; i++) {
  try {
    await conn.execute(createStmts[i]);
    createOk++;
  } catch (err) {
    createFail++;
    if (createFail <= 5) createErrors.push({ index: i, msg: err.message.split('\n')[0] });
  }
}
console.log(`  Created: ${createOk}, Failed: ${createFail}`);
if (createErrors.length > 0) {
  createErrors.forEach(e => console.log(`    [${e.index}] ${e.msg}`));
}

// ── Step 6: INSERT data (FK checks on) ─────────────────────────────────────

console.log('\n── Step 6: Inserting data (topologically ordered) ──────────────────────');
await conn.execute('SET FOREIGN_KEY_CHECKS = 1');

let insertOk = 0, insertFail = 0;
const insertErrors = [];
for (let i = 0; i < orderedInsertStmts.length; i++) {
  try {
    await conn.execute(orderedInsertStmts[i]);
    insertOk++;
  } catch (err) {
    insertFail++;
    if (insertFail <= 10) {
      insertErrors.push({
        index: i,
        preview: orderedInsertStmts[i].trimStart().slice(0, 100),
        msg: err.message.split('\n')[0],
      });
    }
  }
  if ((i + 1) % 20 === 0) process.stdout.write(`  ${i + 1}/${totalInserts} ...\n`);
}
console.log(`\n  Inserted: ${insertOk}, Failed: ${insertFail}`);
if (insertErrors.length > 0) {
  console.log('\n  First 10 errors:');
  insertErrors.forEach(e => console.log(`    [${e.index}] ${e.preview} → ${e.msg}`));
}

// ── Step 7: Verify row counts (exact COUNT, not stale information_schema estimates) ──

console.log('\n── Step 7: Verifying row counts ────────────────────────────────────────');
let srcConn;
try {
  srcConn = await mysql.createConnection({
    host: SOURCE.host, port: SOURCE.port, user: SOURCE.user,
    password: SOURCE.password, database: SOURCE.database,
  });

  // Get table lists from both databases
  const [srcTables] = await srcConn.execute(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME',
    [SOURCE.database]
  );
  const [tgtTables] = await conn.execute(
    'SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME',
    [TARGET.database]
  );

  // Exact COUNT(*) for every table on both sides
  const srcMap = new Map();
  for (const { TABLE_NAME } of srcTables) {
    const [[{ cnt }]] = await srcConn.execute(`SELECT COUNT(*) AS cnt FROM \`${TABLE_NAME}\``);
    srcMap.set(TABLE_NAME, cnt);
  }
  const tgtMap = new Map();
  for (const { TABLE_NAME } of tgtTables) {
    const [[{ cnt }]] = await conn.execute(`SELECT COUNT(*) AS cnt FROM \`${TABLE_NAME}\``);
    tgtMap.set(TABLE_NAME, cnt);
  }
  await srcConn.end();

  console.log(`\n  ${'Table'.padEnd(38)} ${'Source'.padStart(8)} ${'Target'.padStart(8)}  Status`);
  console.log('  ' + '-'.repeat(68));

  let mismatch = 0;
  for (const t of [...new Set([...srcMap.keys(), ...tgtMap.keys()])].sort()) {
    const s = srcMap.get(t) ?? 0;
    const tg = tgtMap.get(t) ?? null;
    const status = tg === null ? '✗ missing' : s === tg ? '✓' : `✗ diff (target=${tg})`;
    if (status !== '✓') mismatch++;
    console.log(`  ${t.padEnd(38)} ${String(s).padStart(8)} ${String(tg ?? '-').padStart(8)}  ${status}`);
  }
  log('Mismatches', String(mismatch));

  // ── Step 8: Arabic data spot-check ──────────────────────────────────────
  console.log('\n── Step 8: Arabic data spot-check ─────────────────────────────────────');
  const [catCheck] = await conn.execute(
    "SELECT name FROM categories WHERE name REGEXP '[\\u0600-\\u06FF]' LIMIT 3"
  );
  if (catCheck.length > 0) {
    console.log('  Categories with Arabic:');
    catCheck.forEach(r => console.log(`    - ${r.name}`));
  }
  const [prodCheck] = await conn.execute(
    "SELECT name FROM products WHERE name REGEXP '[\\u0600-\\u06FF]' LIMIT 3"
  );
  if (prodCheck.length > 0) {
    console.log('  Products with Arabic:');
    prodCheck.forEach(r => console.log(`    - ${r.name}`));
  }

  // ── Step 9: Aiven data integrity (raw query, since Prisma 7 constructor changed) ──
  console.log('\n── Step 9: Aiven data integrity check ─────────────────────────────────');
  try {
    const [[adminCount]] = await conn.execute('SELECT COUNT(*) AS cnt FROM admins');
    const [[productCount]] = await conn.execute('SELECT COUNT(*) AS cnt FROM products');
    const [[categoryCount]] = await conn.execute('SELECT COUNT(*) AS cnt FROM categories');
    console.log(`  ✓ Aiven rows — admins:${adminCount.cnt} products:${productCount.cnt} categories:${categoryCount.cnt}`);
  } catch (err) {
    console.log(`  ⚠ Integrity check warning: ${err.message}`);
  }

  // ── Summary ─────────────────────────────────────────────────────────────
  console.log('\n═══════════════════════════════════════════════════════════════════════');
  log('Source', `${SOURCE.host}:${SOURCE.port} / ${SOURCE.database}`);
  log('Target', `${TARGET.host}:${TARGET.port} / ${TARGET.database}`);
  log('CREATE statements', `${createOk} executed, ${createFail} failed`);
  log('INSERT statements', `${insertOk} executed, ${insertFail} failed`);
  log('Row-count mismatches', String(mismatch));
  console.log('═══════════════════════════════════════════════════════════════════════\n');

  if (mismatch > 0 || createFail > 0 || insertFail > 0) {
    console.log('  ⚠ Migration completed with warnings — review output above.');
    process.exitCode = 1;
  } else {
    console.log('  ✓ Migration complete — all tables and rows match.');
  }
} catch (err) {
  console.error('  ✗ Verification failed:', err.message);
  process.exit(1);
} finally {
  await conn.end();
  try { unlinkSync(DUMP_FILE); console.log('  Dump file cleaned up.'); } catch {}
}
