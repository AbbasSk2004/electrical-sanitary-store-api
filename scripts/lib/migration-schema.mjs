import { createHash } from 'node:crypto';
import { constants, copyFileSync, existsSync, readFileSync, statSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import Decimal from 'decimal.js';

const ExactDecimal = Decimal.clone({ precision: 50 });
export const IDENTIFIER = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
export function mysqlIdentifier(value) {
  if (!IDENTIFIER.test(value)) throw new Error('Unsupported SQL identifier.');
  return `\`${value}\``;
}
export function pgIdentifier(value) {
  if (!IDENTIFIER.test(value)) throw new Error('Unsupported SQL identifier.');
  return `"${value}"`;
}
export function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

/** Preserve an existing native dump; never interpret its SQL or alter its bytes. */
export function copySuppliedMysqlBackup(
  sourceFile,
  archiveDirectory,
  { sourceIsRemote = false } = {},
) {
  const source = resolve(sourceFile);
  const sourceStat = statSync(source);
  if (!sourceStat.isFile() || !sourceStat.size)
    throw new Error('Supplied MySQL backup must be a nonempty readable SQL file.');
  const bytes = readFileSync(source);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('Supplied MySQL backup must be decrypted, decompressed, readable UTF-8 SQL.');
  }
  const completion = text.match(/^-- Dump completed on ([^\r\n]+)$/m);
  if (!completion)
    throw new Error('Supplied MySQL backup lacks the native dump completion marker.');
  const provenance = {
    origin: 'supplied native MySQL dump',
    suppliedFileName: basename(source),
    sourceFileModifiedAt: sourceStat.mtime.toISOString(),
    dumpCompletedOn: completion[1].trim(),
  };
  const sidecar = `${source}.provenance.json`;
  if (existsSync(sidecar)) {
    if (statSync(sidecar).size > 8192)
      throw new Error('Supplied backup provenance exceeds the safe metadata size limit.');
    const sidecarBytes = readFileSync(sidecar);
    let supplied;
    try {
      supplied = JSON.parse(sidecarBytes);
    } catch {
      throw new Error('Supplied backup provenance must be valid JSON metadata.');
    }
    const allowed = [
      'origin',
      'objectName',
      'uploadedAt',
      'backupCreatedAt',
      'encryptedSha256',
      'compressedSha256',
    ];
    if (
      !supplied ||
      Array.isArray(supplied) ||
      typeof supplied !== 'object' ||
      Object.keys(supplied).some((key) => !allowed.includes(key))
    )
      throw new Error(
        'Supplied backup provenance contains unsupported fields; credentials and connection URLs are not accepted.',
      );
    if (
      Object.hasOwn(supplied, 'origin') &&
      !['Backblaze B2', 'local native MySQL dump', 'supplied native MySQL dump'].includes(
        supplied.origin,
      )
    )
      throw new Error('Supplied backup provenance origin is unsupported.');
    if (
      Object.hasOwn(supplied, 'objectName') &&
      (typeof supplied.objectName !== 'string' ||
        !/^backups\/db_backup_\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}\.sql\.gz\.gpg$/.test(
          supplied.objectName,
        ))
    )
      throw new Error(
        'Supplied backup provenance object name must use the existing encrypted backup naming convention.',
      );
    for (const key of ['uploadedAt', 'backupCreatedAt'])
      if (
        Object.hasOwn(supplied, key) &&
        (typeof supplied[key] !== 'string' ||
          !/^[0-9T:.+\-Z ]{1,40}$/.test(supplied[key]) ||
          !Number.isFinite(Date.parse(supplied[key])))
      )
        throw new Error('Supplied backup provenance dates must be valid timestamps.');
    for (const key of ['encryptedSha256', 'compressedSha256'])
      if (
        Object.hasOwn(supplied, key) &&
        (typeof supplied[key] !== 'string' || !/^[a-fA-F0-9]{64}$/.test(supplied[key]))
      )
        throw new Error('Supplied backup provenance checksums must be SHA-256 values.');
    Object.assign(provenance, supplied, { sidecarSha256: digest(sidecarBytes) });
  }
  const file = resolve(archiveDirectory, 'source-mysql.sql');
  copyFileSync(source, file, constants.COPYFILE_EXCL);
  if (digest(readFileSync(file)) !== digest(bytes))
    throw new Error('Supplied MySQL backup changed while being copied; the archive is incomplete.');
  return {
    file: basename(file),
    bytes: bytes.length,
    sha256: digest(bytes),
    provenance,
    role: sourceIsRemote ? 'historical-native-backup' : 'supplied-native-backup',
    snapshotRelationship:
      'Canonical source snapshot is read independently; timestamp or record equality with this supplied dump has not been verified.',
    restorationStatus:
      'Not verified by the copy operation; a disposable native restore is required.',
    status: sourceIsRemote
      ? 'Readable historical native MySQL backup supplied; canonical snapshot is read separately'
      : 'Readable supplied native MySQL backup; canonical snapshot is read separately',
  };
}

// Read the preserved production baseline rather than maintaining a second model.
export function parseMysqlBaseline(file) {
  const sql = readFileSync(file, 'utf8');
  const tables = [];
  for (const match of sql.matchAll(
    /CREATE TABLE `([^`]+)` \(([\s\S]*?)\) DEFAULT CHARACTER SET/g,
  )) {
    const table = { name: match[1], columns: [], indexes: [], foreignKeys: [] };
    for (const line of match[2].split(/\r?\n/)) {
      const column = line.match(
        /^\s*`([^`]+)`\s+(VARCHAR\(\d+\)|TEXT|BOOLEAN|INTEGER|DATETIME\(\d+\)|DECIMAL\(\d+,\s*\d+\)|ENUM\([^)]*\))\s+(NOT NULL|NULL)(.*?)[,]?$/,
      );
      if (column) {
        const type = column[2].toLowerCase().replace(/\s/g, '');
        const kind = type.startsWith('decimal')
          ? 'decimal'
          : type.startsWith('datetime')
            ? 'datetime'
            : type === 'boolean'
              ? 'boolean'
              : type === 'integer'
                ? 'integer'
                : type.startsWith('enum')
                  ? 'enum'
                  : 'string';
        const defaultMatch = column[4].replace(/,$/, '').match(/DEFAULT\s+(.+)$/);
        const definition = {
          name: column[1],
          type,
          kind,
          nullable: column[3] === 'NULL',
          default: defaultMatch?.[1] ?? null,
        };
        if (kind === 'decimal')
          [definition.precision, definition.scale] = type.match(/\d+/g).map(Number);
        if (kind === 'enum')
          definition.values = [...type.matchAll(/'([^']+)'/g)].map((value) =>
            value[1].toUpperCase(),
          );
        table.columns.push(definition);
        continue;
      }
      const index = line.match(/\s*(UNIQUE INDEX|INDEX|PRIMARY KEY)(?: `([^`]+)`)?\s*\(([^)]+)\)/);
      if (index)
        table.indexes.push({
          name: index[2] ?? 'PRIMARY',
          unique: index[1] !== 'INDEX',
          primary: index[1] === 'PRIMARY KEY',
          columns: [...index[3].matchAll(/`([^`]+)`/g)].map((value) => value[1]),
        });
    }
    if (!table.columns.length) throw new Error(`No baseline columns found for ${table.name}.`);
    tables.push(table);
  }
  for (const match of sql.matchAll(
    /ALTER TABLE `([^`]+)` ADD CONSTRAINT `([^`]+)` FOREIGN KEY \(`([^`]+)`\) REFERENCES `([^`]+)`\(`([^`]+)`\) ON DELETE (\w+) ON UPDATE (\w+)/g,
  )) {
    const table = tables.find((item) => item.name === match[1]);
    table.foreignKeys.push({
      name: match[2],
      column: match[3],
      referencedTable: match[4],
      referencedColumn: match[5],
      deleteRule: match[6],
      updateRule: match[7],
    });
    // MySQL creates a supporting index automatically if no index starts here.
    if (!table.indexes.some((index) => index.columns[0] === match[3]))
      table.indexes.push({ name: match[2], unique: false, primary: false, columns: [match[3]] });
  }
  if (tables.length !== 17)
    throw new Error(
      'The archived MySQL baseline must describe exactly 17 application tables. Review schema changes before migrating.',
    );
  return tables;
}

export function insertionOrder(tables) {
  const ordered = [];
  const pending = new Map(tables.map((table) => [table.name, table]));
  while (pending.size) {
    const ready = [...pending.values()].filter((table) =>
      table.foreignKeys.every((fk) => !pending.has(fk.referencedTable)),
    );
    if (!ready.length)
      throw new Error('Cyclic foreign keys require a reviewed migration strategy.');
    for (const table of ready) {
      ordered.push(table);
      pending.delete(table.name);
    }
  }
  return ordered;
}

export function normalizeValue(column, value) {
  if (value === null) {
    if (!column.nullable) throw new Error(`Null in required column ${column.name}.`);
    return null;
  }
  const text = String(value);
  if (column.kind === 'boolean') {
    if (text === '0' || value === false) return false;
    if (text === '1' || value === true) return true;
    throw new Error(`Invalid boolean in ${column.name}; no implicit conversion is allowed.`);
  }
  if (column.kind === 'integer') {
    if (!/^-?\d+$/.test(text)) throw new Error(`Invalid integer in ${column.name}.`);
    const integer = BigInt(text);
    if (integer < -2147483648n || integer > 2147483647n)
      throw new Error(`Integer overflow in ${column.name}.`);
    return integer.toString();
  }
  if (column.kind === 'decimal') {
    const decimal = text.match(/^(-?)(\d+)(?:\.(\d+))?$/);
    if (
      !decimal ||
      (decimal[3]?.length ?? 0) > column.scale ||
      decimal[2].replace(/^0+/, '').length > column.precision - column.scale
    )
      throw new Error(`Invalid precision/scale in ${column.name}; no rounding is allowed.`);
    return new ExactDecimal(text).toFixed(column.scale);
  }
  if (column.kind === 'datetime') {
    if (!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\.\d{3}$/.test(text))
      throw new Error(`Invalid/zero date in ${column.name}; manual correction is required.`);
    const date = new Date(`${text.replace(' ', 'T')}Z`);
    if (!Number.isFinite(date.getTime()) || date.toISOString() !== `${text.replace(' ', 'T')}Z`)
      throw new Error(`Invalid/zero date in ${column.name}; manual correction is required.`);
    return text;
  }
  if (column.kind === 'enum' && !column.values.includes(text))
    throw new Error(`Unrecognized enum in ${column.name}.`);
  if (text.includes('\u0000'))
    throw new Error(
      `Invalid NUL byte in ${column.name}; PostgreSQL text requires manual correction before migration.`,
    );
  return text;
}

export function rowFingerprint(rows) {
  const values = rows
    .map((row) => JSON.stringify(row))
    .sort((a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b)));
  const hash = createHash('sha256');
  for (const value of values) hash.update(value).update('\n');
  return hash.digest('hex');
}

export function financialSummary(tables, rowsByTable) {
  const totals = {};
  for (const table of tables)
    for (let i = 0; i < table.columns.length; i++) {
      const column = table.columns[i];
      if (column.kind !== 'decimal') continue;
      totals[`${table.name}.${column.name}`] = rowsByTable[table.name]
        .reduce((sum, row) => sum.plus(row[i] ?? '0'), new ExactDecimal(0))
        .toFixed(column.scale);
    }
  const amount = (name) => new ExactDecimal(totals[name] ?? '0');
  const netSales = amount('sales.total_amount').minus(amount('sale_returns.total_amount'));
  const netCogs = amount('sale_items.cogs_line_total').minus(
    amount('sale_return_items.cogs_line_total'),
  );
  const netPurchases = amount('purchases.total_amount').minus(
    amount('purchase_returns.total_amount'),
  );
  const expenses = amount('expenses.amount');
  const products = tables.find((table) => table.name === 'products');
  const productIndex = (name) => products.columns.findIndex((column) => column.name === name);
  let inventoryCost = new ExactDecimal(0),
    inventoryRetail = new ExactDecimal(0),
    stockUnits = 0n,
    activeStockUnits = 0n;
  const productStocks = new Map();
  for (const row of rowsByTable.products) {
    const quantity = BigInt(row[productIndex('stock_quantity')]);
    productStocks.set(row[productIndex('id')], quantity);
    stockUnits += quantity;
    if (!row[productIndex('is_active')]) continue;
    activeStockUnits += quantity;
    inventoryCost = inventoryCost.plus(
      new ExactDecimal(row[productIndex('cost_price')]).times(quantity.toString()),
    );
    inventoryRetail = inventoryRetail.plus(
      new ExactDecimal(row[productIndex('selling_price')]).times(quantity.toString()),
    );
  }
  const movements = tables.find((table) => table.name === 'stock_movements');
  const movementIndex = (name) => movements.columns.findIndex((column) => column.name === name);
  const movementStocks = new Map();
  let ledgerUnits = 0n;
  for (const row of rowsByTable.stock_movements) {
    const quantity = BigInt(row[movementIndex('quantity')]);
    const product = row[movementIndex('product_id')];
    movementStocks.set(product, (movementStocks.get(product) ?? 0n) + quantity);
    ledgerUnits += quantity;
  }
  const ledgerMismatchProducts = [...productStocks].filter(
    ([id, quantity]) => quantity !== (movementStocks.get(id) ?? 0n),
  ).length;
  const historical = {};
  for (const [tableName, dateName, amountName] of [
    ['sales', 'sale_date', 'total_amount'],
    ['sale_returns', 'return_date', 'total_amount'],
    ['purchases', 'purchase_date', 'total_amount'],
    ['purchase_returns', 'return_date', 'total_amount'],
    ['expenses', 'expense_date', 'amount'],
  ]) {
    const table = tables.find((item) => item.name === tableName);
    const dateIndex = table.columns.findIndex((column) => column.name === dateName);
    const amountIndex = table.columns.findIndex((column) => column.name === amountName);
    for (const row of rowsByTable[tableName]) {
      const key = `${tableName}:${row[dateIndex].slice(0, 10)}`;
      historical[key] = new ExactDecimal(historical[key] ?? '0').plus(row[amountIndex]).toFixed(2);
    }
  }
  return {
    decimalColumnTotals: totals,
    netSales: netSales.toFixed(2),
    capturedNetCogs: netCogs.toFixed(2),
    grossProfit: netSales.minus(netCogs).toFixed(2),
    totalExpenses: expenses.toFixed(2),
    netProfit: netSales.minus(netCogs).minus(expenses).toFixed(2),
    netPurchases: netPurchases.toFixed(2),
    cashMovement: netSales.minus(netPurchases).minus(expenses).toFixed(2),
    activeInventoryCostExact: inventoryCost.toFixed(4),
    activeInventoryValueReported: inventoryCost
      .toDecimalPlaces(2, ExactDecimal.ROUND_HALF_UP)
      .toFixed(2),
    activeInventoryRetail: inventoryRetail.toFixed(2),
    stockUnits: stockUnits.toString(),
    activeStockUnits: activeStockUnits.toString(),
    ledgerUnits: ledgerUnits.toString(),
    ledgerMismatchProducts,
    dailyTotals: Object.fromEntries(
      Object.entries(historical).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
}
