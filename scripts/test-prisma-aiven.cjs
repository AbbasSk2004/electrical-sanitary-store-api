const { PrismaMariaDb } = require('@prisma/adapter-mariadb');
const { PrismaClient } = require('@prisma/client');

// Build Aiven connection string (read from .env, never print the password)
const { readFileSync } = require('fs');
const { resolve } = require('path');
const envLines = readFileSync(resolve(__dirname, '..', '.env'), 'utf8').split('\n');
const env = {};
for (const line of envLines) {
  const t = line.trim();
  if (!t || t.startsWith('#')) continue;
  const eq = t.indexOf('=');
  if (eq === -1) continue;
  const key = t.slice(0, eq).trim();
  let val = t.slice(eq + 1).trim();
  if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) val = val.slice(1, -1);
  env[key] = val;
}

const aivenUrl = `mysql://${env.AIVEN_DB_USER}:${env.AIVEN_DB_PASSWORD}@${env.AIVEN_DB_HOST}:${env.AIVEN_DB_PORT}/${env.AIVEN_DB_NAME}`;

async function main() {
  const prisma = new PrismaClient({
    adapter: new PrismaMariaDb(aivenUrl),
    log: ['warn', 'error'],
  });
  await prisma.$connect();
  console.log('✓ Prisma connected to Aiven');

  const [adminCount, productCount, categoryCount, purchaseCount, saleCount] = await Promise.all([
    prisma.admin.count(),
    prisma.product.count(),
    prisma.category.count(),
    prisma.purchase.count(),
    prisma.sale.count(),
  ]);
  console.log(`  admins:${adminCount} products:${productCount} categories:${categoryCount} purchases:${purchaseCount} sales:${saleCount}`);

  const arabicProduct = await prisma.product.findFirst({
    where: { name: { contains: 'قاطع' } },
    select: { name: true, slug: true, sellingPrice: true },
  });
  console.log('  Arabic product:', arabicProduct ? arabicProduct.name : 'NOT FOUND');

  const admin = await prisma.admin.findUnique({ where: { username: 'abbas' } });
  console.log('  Admin abbas:', admin ? 'found ✓' : 'NOT FOUND ✗');

  // Check _prisma_migrations
  const migrateRows = await prisma.$queryRawUnsafe(
    "SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY started_at"
  );
  console.log('  _prisma_migrations rows:', migrateRows.length);
  for (const r of migrateRows) console.log(`    - ${r.migration_name} (${r.finished_at})`);

  await prisma.$disconnect();
  console.log('\n✓ Prisma Aiven compatibility verified');
}

main().catch(err => { console.error('✗', err.message); process.exit(1); });
