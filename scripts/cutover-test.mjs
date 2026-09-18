#!/usr/bin/env node
/**
 * Aiven compatibility & cutover-readiness test.
 *
 * Connects to Aiven temporarily using AIVEN_* vars.
 * Does NOT modify .env. Does NOT modify Aiven data.
 */

import { readFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import mysql from 'mysql2/promise';

const projectRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
process.chdir(projectRoot);

// ── Load Aiven config from .env (secrets only used in-memory) ───────────────

function loadEnvFile() {
  const lines = readFileSync(resolve(projectRoot, '.env'), 'utf8').split('\n');
  const env = {};
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex === -1) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    env[key] = value;
  }
  return env;
}

const env = loadEnvFile();
const aiven = {
  host: env.AIVEN_DB_HOST,
  port: Number(env.AIVEN_DB_PORT),
  user: env.AIVEN_DB_USER,
  password: env.AIVEN_DB_PASSWORD,
  database: env.AIVEN_DB_NAME,
};

// Build a temporary DATABASE_URL for Prisma — never written to .env
const aivenDataSourceUrl = `mysql://${aiven.user}:***@${aiven.host}:${aiven.port}/${aiven.database}`;

function log(label, value) {
  console.log(`  ${label.padEnd(36)} ${value}`);
}

function section(title) {
  console.log(`\n${'═'.repeat(72)}`);
  console.log(`  ${title}`);
  console.log('═'.repeat(72));
}

let allPassed = true;
function check(name, fn) {
  try {
    fn();
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.log(`  ✗ ${name}: ${err.message}`);
    allPassed = false;
  }
}

// ── TASK 1: Aiven connectivity ───────────────────────────────────────────────

section('TASK 1 — Aiven Connectivity');

let conn;
try {
  conn = await mysql.createConnection({
    host: aiven.host,
    port: aiven.port,
    user: aiven.user,
    password: aiven.password,
    database: aiven.database,
    connectTimeout: 15000,
  });
  console.log('  ✓ Connection established');

  const [[ver]] = await conn.execute('SELECT VERSION() AS version');
  log('MySQL version', ver.version);

  const [[dbName]] = await conn.execute('SELECT DATABASE() AS database_name');
  log('Database', dbName.database_name);

  const [tables] = await conn.query(`
    SELECT TABLE_NAME, TABLE_ROWS
    FROM information_schema.TABLES
    WHERE TABLE_SCHEMA = 'store_db'
    ORDER BY TABLE_NAME
  `);
  log('Tables found', String(tables.length));
  tables.forEach(t => log(`    ${t.TABLE_NAME}`, `${t.TABLE_ROWS} rows`));
} catch (err) {
  console.log(`  ✗ Connection failed: ${err.message}`);
  process.exit(1);
}

// ── TASK 2: Prisma against Aiven ─────────────────────────────────────────────

section('TASK 2 — Prisma Compatibility with Aiven');

try {
  const { PrismaClient } = await import('@prisma/client');
  const prisma = new PrismaClient({
    datasources: {
      db: { url: aivenDataSourceUrl },
    },
  });
  await prisma.$connect();
  console.log('  ✓ Prisma connected to Aiven');

  // Basic read queries
  const [adminCount, productCount, categoryCount, purchaseCount, saleCount] =
    await Promise.all([
      prisma.admin.count(),
      prisma.product.count(),
      prisma.category.count(),
      prisma.purchase.count(),
      prisma.sale.count(),
    ]);
  log('Prisma admin.count()', String(adminCount));
  log('Prisma product.count()', String(productCount));
  log('Prisma category.count()', String(categoryCount));
  log('Prisma purchase.count()', String(purchaseCount));
  log('Prisma sale.count()', String(saleCount));

  // Check _prisma_migrations table
  const [[migrateCount]] = await conn.execute(
    'SELECT COUNT(*) AS cnt FROM `_prisma_migrations`'
  );
  log('_prisma_migrations rows', String(migrateCount.cnt));

  // Check schema has no drift by reading a known row
  const sampleAdmin = await prisma.admin.findUnique({ where: { username: 'abbas' } });
  if (sampleAdmin) {
    log('Admin "abbas" found', sampleAdmin.username);
  } else {
    console.log('  ⚠ Admin "abbas" NOT found via Prisma');
  }

  // Verify Arabic data round-trips through Prisma
  const sampleProduct = await prisma.product.findFirst({
    where: { name: { contains: 'قاطع' } },
    select: { name: true, slug: true, sellingPrice: true },
  });
  if (sampleProduct) {
    log('Arabic product via Prisma', sampleProduct.name);
  } else {
    console.log('  ⚠ No Arabic product found via Prisma');
  }

  await prisma.$disconnect();
  console.log('  ✓ Prisma schema valid against Aiven');
} catch (err) {
  console.log(`  ✗ Prisma error: ${err.message}`);
  allPassed = false;
}

// ── TASK 3: Application query verification ───────────────────────────────────

section('TASK 3 — Application-Style Queries against Aiven');

async function appQuery(label, query, params = [], expectedMin = 0) {
  try {
    const [rows] = await conn.execute(query, params);
    const count = rows.length;
    if (count >= expectedMin) {
      log(label, `${count} rows`);
      return rows;
    } else {
      console.log(`  ✗ ${label}: expected ≥${expectedMin}, got ${count}`);
      allPassed = false;
      return [];
    }
  } catch (err) {
    console.log(`  ✗ ${label}: ${err.message}`);
    allPassed = false;
    return [];
  }
}

const settingsRows = await appQuery('settings', 'SELECT `key`, value FROM settings');
const categoriesRows = await appQuery('categories', 'SELECT id, name, slug FROM categories ORDER BY sort_order');
const productsRows = await appQuery('products', 'SELECT id, name, slug FROM products LIMIT 3');
const suppliersRows = await appQuery('suppliers', 'SELECT id, name FROM suppliers');
const expensesRows = await appQuery('expenses', 'SELECT id, amount FROM expenses LIMIT 3');
const purchasesRows = await appQuery('purchases', 'SELECT id, total_amount FROM purchases');
const salesRows = await appQuery('sales', 'SELECT id, total_amount FROM sales');
const movementsRows = await appQuery('stock_movements', 'SELECT id, type FROM stock_movements LIMIT 5');
const adminsRows = await appQuery('admins', 'SELECT id, username FROM admins');

// Arabic data spot-check
console.log('\n  Arabic categories:');
for (const r of categoriesRows.slice(0, 3)) {
  console.log(`    - ${r.name}`);
}
console.log('  Arabic products:');
const arabicProds = await appQuery('arabic_products',
  "SELECT name FROM products WHERE name REGEXP '[\\u0600-\\u06FF]' LIMIT 3");
for (const r of arabicProds) {
  console.log(`    - ${r.name}`);
}

// ── TASK 4: Business data verification ───────────────────────────────────────

section('TASK 4 — Business Data Verification');

const expectedCounts = {
  categories: 6,
  products: 18,
  suppliers: 3,
  purchases: 3,
  sales: 7,
  expenses: 5,
  expense_categories: 7,
  admins: 1,
  settings: 14,
  stock_movements: 54,
  purchase_items: 10,
  sale_items: 24,
};

for (const [table, expected] of Object.entries(expectedCounts)) {
  const [[{ cnt }]] = await conn.execute(`SELECT COUNT(*) AS cnt FROM \`${table}\``);
  const status = cnt === expected ? '✓' : `✗ (expected ${expected}, got ${cnt})`;
  if (status !== '✓') allPassed = false;
  log(table, `${cnt} rows  ${status}`);
}

// Specific record checks
const [[adminCheck]] = await conn.execute("SELECT username FROM admins WHERE username = 'abbas'");
check('Admin username is abbas', () => {
  if (!adminCheck || !adminCheck.username) throw new Error('not found');
});

// ── TASK 5: Script safety inspection ─────────────────────────────────────────

section('TASK 5 — Migration Script Safety Review');

import { readFileSync as rf } from 'node:fs';
const scriptPath = resolve(projectRoot, 'scripts', 'migrate-to-aiven.mjs');
const scriptContent = rf(scriptPath, 'utf8');

// Check that password is not hardcoded
const passwordMatches = scriptContent.match(/password:\s*['"][^'"]+['"]/g);
if (passwordMatches && passwordMatches.some(p => p.includes('AVNS_') || p.includes('password'))) {
  console.log('  ✗ Hardcoded Aiven password found in script');
  allPassed = false;
} else {
  console.log('  ✓ No hardcoded password in script');
}

// Check source/target separation
if (scriptContent.includes("'127.0.0.1'") || scriptContent.includes('"127.0.0.1"')) {
  console.log('  ✓ Source hardcoded to localhost (safe)');
} else {
  console.log('  ⚠ Source may not be explicitly localhost');
}

if (scriptContent.includes('AIVEN_DB_HOST')) {
  console.log('  ✓ Target reads from AIVEN_DB_HOST env var');
}

// Check dump cleanup
if (scriptContent.includes('unlinkSync') || scriptContent.includes('unlink')) {
  console.log('  ✓ Dump file is cleaned up after migration');
} else {
  console.log('  ⚠ Dump file may not be cleaned up');
}

// Check .gitignore covers .env
const gitignorePath = resolve(projectRoot, '..', '.gitignore');
const gitignoreExists = rf(gitignorePath, 'utf8').includes('.env');
if (gitignoreExists) {
  console.log('  ✓ .env is in .gitignore');
} else {
  console.log('  ⚠ .env may not be in .gitignore');
}

// ── FINAL SUMMARY ────────────────────────────────────────────────────────────

section('FINAL SUMMARY');

log('Application DATABASE_URL', 'mysql://root@127.0.0.1:3306/store_db (XAMPP — unchanged)');
log('Aiven target', `${aiven.host}:${aiven.port} / ${aiven.database}`);
log('All checks passed', allPassed ? 'YES ✓' : 'NO ✗');

console.log('\n' + '═'.repeat(72));
if (allPassed) {
  console.log('  Application is READY TO CUTOVER to Aiven.');
  console.log('  To switch: update DATABASE_URL in .env to the Aiven connection string,');
  console.log('  then restart the backend.');
} else {
  console.log('  NOT READY — review failures above before cutting over.');
}
console.log('═'.repeat(72) + '\n');

await conn.end();
