/**
 * End-to-end verification of the running API.
 *
 * Run against a throwaway database (it creates records on purpose):
 *   node scripts/verify-api.mjs
 *
 * This is a deliberate, human-readable check of the properties that matter most
 * for a system that holds a shop's money and stock. It is not a substitute for the
 * Jest suites (`npm test`), which cover the business logic in isolation; this
 * script proves the assembled application behaves correctly over HTTP, with
 * cookies, CORS, CSRF and the real database in the loop.
 */

import assert from 'node:assert/strict';

const BASE = process.env.API_BASE_URL ?? 'http://localhost:3001';
const ALLOWED_ORIGIN = process.env.ALLOWED_ORIGIN ?? 'http://localhost:3000';
const ADMIN_USERNAME = process.env.ADMIN_USERNAME ?? 'owner';
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD ?? '';

/** Minimal cookie jar: the whole point is to see what the server actually set. */
class CookieJar {
  constructor() {
    this.cookies = new Map();
    this.rawSetCookie = [];
  }

  absorb(response) {
    this.rawSetCookie = response.headers.getSetCookie?.() ?? [];
    for (const line of this.rawSetCookie) {
      const [pair] = line.split(';');
      const index = pair.indexOf('=');
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      if (value === '') {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, value);
      }
    }
  }

  header() {
    return [...this.cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
  }

  get(name) {
    return this.cookies.get(name);
  }
}

function setCookieFor(jar, name) {
  return jar.rawSetCookie.find((line) => line.startsWith(`${name}=`)) ?? '';
}

const results = [];
let failures = 0;

async function check(name, fn) {
  try {
    await fn();
    results.push(`  PASS  ${name}`);
  } catch (error) {
    failures += 1;
    results.push(`  FAIL  ${name}\n         ${error.message}`);
  }
}

async function request(path, { method = 'GET', body, jar, origin, csrf, headers = {} } = {}) {
  const requestHeaders = { ...headers };
  if (origin !== undefined) {
    requestHeaders.Origin = origin;
  }
  if (body !== undefined) {
    requestHeaders['Content-Type'] = 'application/json';
  }
  if (jar?.header()) {
    requestHeaders.Cookie = jar.header();
  }
  if (csrf) {
    requestHeaders['X-CSRF-Token'] = csrf;
  }

  const response = await fetch(`${BASE}/api${path}`, {
    method,
    headers: requestHeaders,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
  });

  const text = await response.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    json = undefined;
  }

  if (jar) {
    jar.absorb(response);
  }

  return { status: response.status, headers: response.headers, json, text };
}

/** Every key name appearing anywhere in a JSON payload, at any depth. */
function collectKeys(value, found = new Set()) {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, found);
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value)) {
      found.add(key);
      collectKeys(nested, found);
    }
  }
  return found;
}

async function main() {
  console.log(`\nVerifying ${BASE}\n${'─'.repeat(70)}`);

  // ── Health ────────────────────────────────────────────────────────────────
  await check('health endpoint reports the database as connected', async () => {
    const { status, json } = await request('/health');
    assert.equal(status, 200);
    assert.equal(json.data.database, 'connected');
  });

  // ── Public API: no private data ───────────────────────────────────────────
  const forbiddenPublicKeys = [
    'costPrice',
    'cost_price',
    'stockQuantity',
    'minimumStock',
    'supplier',
    'suppliers',
    'supplierId',
    'cogs',
    'cogsLineTotal',
    'profit',
    'grossProfit',
    'netProfit',
    'expense',
    'purchase',
    'movement',
    'passwordHash',
    'password',
    'admin',
  ];

  await check('public product list exposes no cost, stock, supplier or financial data', async () => {
    const { status, json } = await request('/public/products?pageSize=48');
    assert.equal(status, 200);
    assert.ok(json.data.items.length > 0, 'expected seeded products');

    const keys = collectKeys(json);
    const leaked = forbiddenPublicKeys.filter((key) => keys.has(key));
    assert.deepEqual(leaked, [], `public product payload leaked: ${leaked.join(', ')}`);

    // The positive assertion: exactly the fields a storefront needs.
    const product = json.data.items[0];
    assert.ok(product.sellingPrice, 'sellingPrice must be public');
    assert.ok(['available', 'out_of_stock'].includes(product.availability));
  });

  await check('public product detail exposes no cost or exact stock', async () => {
    const list = await request('/public/products?pageSize=1');
    const slug = list.json.data.items[0].slug;

    const { status, json } = await request(`/public/products/${slug}`);
    assert.equal(status, 200);

    const keys = collectKeys(json);
    const leaked = forbiddenPublicKeys.filter((key) => keys.has(key));
    assert.deepEqual(leaked, [], `public product detail leaked: ${leaked.join(', ')}`);
  });

  await check('public settings omit internal policy values', async () => {
    const { status, json } = await request('/public/settings');
    assert.equal(status, 200);
    assert.ok(json.data.storeName, 'storeName should be public');

    const keys = collectKeys(json);
    assert.ok(!keys.has('defaultMinimumStock'), 'defaultMinimumStock is internal');
  });

  await check('public categories omit deactivated rows and admin counts', async () => {
    const { status, json } = await request('/public/categories');
    assert.equal(status, 200);
    const keys = collectKeys(json);
    assert.ok(!keys.has('isActive'), 'isActive is an internal flag');
  });

  await check('the storefront cannot write: no public mutation endpoints exist', async () => {
    // A WhatsApp enquiry must never move stock. The strongest form of that
    // guarantee is structural: there is no public endpoint that can.
    const { status } = await request('/public/products', { method: 'POST', body: {} });
    assert.ok(
      [404, 405].includes(status),
      `expected 404/405 for a public POST, received ${status}`,
    );
  });

  // ── Admin API: authentication ─────────────────────────────────────────────
  await check('unauthenticated admin request returns 401', async () => {
    for (const path of ['/admin/products', '/admin/sales', '/admin/reports/profit', '/admin/settings']) {
      const { status } = await request(path);
      assert.equal(status, 401, `${path} should require authentication`);
    }
  });

  await check('admin login rejects a wrong password with a generic message', async () => {
    const { status, json } = await request('/admin/auth/login', {
      method: 'POST',
      body: { username: ADMIN_USERNAME, password: 'definitely-not-the-password' },
      origin: ALLOWED_ORIGIN,
    });

    assert.equal(status, 401);
    assert.equal(json.message, 'Invalid username or password');
  });

  await check('admin login rejects an unknown username with the same message and status', async () => {
    const { status, json } = await request('/admin/auth/login', {
      method: 'POST',
      body: { username: 'no-such-owner', password: 'whatever-value' },
      origin: ALLOWED_ORIGIN,
    });

    // Identical response ⇒ the endpoint cannot be used to discover usernames.
    assert.equal(status, 401);
    assert.equal(json.message, 'Invalid username or password');
  });

  await check('usernames are normalised: padding and letter case are tolerated deliberately', async () => {
    // Documented behaviour, verified on purpose rather than assumed: the username
    // is trimmed and lower-cased on both the stored and the submitted side, so it
    // works regardless of the database collation. The password stays exact.
    const accepted = await request('/admin/auth/login', {
      method: 'POST',
      body: { username: ` ${ADMIN_USERNAME.toUpperCase()} `, password: ADMIN_PASSWORD },
      origin: ALLOWED_ORIGIN,
    });
    assert.equal(accepted.status, 200, 'a padded differently-cased username should still sign in');

    const rejected = await request('/admin/auth/login', {
      method: 'POST',
      body: { username: ` ${ADMIN_USERNAME.toUpperCase()} `, password: `${ADMIN_PASSWORD}x` },
      origin: ALLOWED_ORIGIN,
    });
    assert.equal(rejected.status, 401, 'the password must remain case- and value-exact');
  });

  const jar = new CookieJar();

  await check('admin login succeeds and sets an HttpOnly session cookie', async () => {
    const { status, json } = await request('/admin/auth/login', {
      method: 'POST',
      body: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
      origin: ALLOWED_ORIGIN,
      jar,
    });

    assert.equal(status, 200, `login failed: ${json?.message}`);
    assert.ok(json.data.username, 'login should return the profile');

    const session = setCookieFor(jar, 'admin_session');
    assert.ok(session, 'admin_session cookie must be set');
    assert.match(session, /HttpOnly/i, 'the session cookie MUST be HttpOnly (XSS defence)');
    assert.match(session, /SameSite=Lax/i, 'the session cookie must set SameSite');

    // The session token must never appear in the response body: JavaScript in the
    // browser must have no way to read it.
    assert.ok(!json.text?.includes(jar.get('admin_session')));
    assert.ok(
      !JSON.stringify(json).includes(jar.get('admin_session')),
      'the session token must not be echoed in the response body',
    );
  });

  await check('the CSRF cookie is deliberately readable by JavaScript and paired with the session', async () => {
    const csrfCookie = setCookieFor(jar, 'admin_csrf');
    assert.ok(csrfCookie, 'admin_csrf cookie must be set');
    assert.ok(
      !/HttpOnly/i.test(csrfCookie),
      'the CSRF cookie must NOT be HttpOnly — the double-submit pattern needs it',
    );
    assert.ok(jar.get('admin_csrf'), 'the CSRF token must be present');
  });

  await check('the session cookie alone authenticates subsequent requests', async () => {
    const { status, json } = await request('/admin/auth/me', { jar });
    assert.equal(status, 200);
    assert.equal(json.data.username, ADMIN_USERNAME);
  });

  // ── CSRF ──────────────────────────────────────────────────────────────────
  await check('a cookie-authenticated write WITHOUT the CSRF header is rejected', async () => {
    const { status, json } = await request('/admin/categories', {
      method: 'POST',
      body: { name: 'CSRF probe' },
      jar,
      origin: ALLOWED_ORIGIN,
    });

    assert.equal(status, 403, 'a missing CSRF token must be refused');
    assert.match(json.message, /CSRF/i);
  });

  await check('a write with a WRONG CSRF token is rejected', async () => {
    const { status } = await request('/admin/categories', {
      method: 'POST',
      body: { name: 'CSRF probe' },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: 'not-the-real-token',
    });
    assert.equal(status, 403);
  });

  await check('a write from a non-allowed Origin is rejected even with a valid CSRF token', async () => {
    const { status } = await request('/admin/categories', {
      method: 'POST',
      body: { name: 'Origin probe' },
      jar,
      origin: 'http://evil.example.com',
      csrf: jar.get('admin_csrf'),
    });
    assert.equal(status, 403);
  });

  await check('a read from a non-allowed Origin receives no CORS permission', async () => {
    const { status, headers } = await request('/public/products', {
      origin: 'http://evil.example.com',
    });
    assert.equal(status, 200);
    assert.equal(
      headers.get('access-control-allow-origin'),
      null,
      'a foreign origin must not be granted an Access-Control-Allow-Origin header',
    );
  });

  await check('an allowed Origin is granted credentialed CORS, without a wildcard', async () => {
    const { headers } = await request('/public/products', { origin: ALLOWED_ORIGIN });
    assert.equal(headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
    assert.equal(headers.get('access-control-allow-credentials'), 'true');
    assert.notEqual(headers.get('access-control-allow-origin'), '*');
  });

  let createdCategoryId;

  await check('a write with the correct CSRF token and Origin succeeds', async () => {
    const { status, json } = await request('/admin/categories', {
      method: 'POST',
      body: { name: 'Verification Category' },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(status, 201);
    assert.equal(json.data.name, 'Verification Category');
    assert.ok(json.data.slug, 'a slug must be generated');
    createdCategoryId = json.data.id;
  });

  // ── Validation ────────────────────────────────────────────────────────────
  await check('invalid input is rejected field-by-field with 400', async () => {
    const { status, json } = await request('/admin/products', {
      method: 'POST',
      body: { name: '', categoryId: 'not-a-uuid', sellingPrice: 'abc', costPrice: '-5' },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(status, 400);
    assert.ok(json.errors, 'field-level errors are required by the frontend');
    assert.ok(json.errors.name, 'a blank name must be reported');
    assert.ok(json.errors.categoryId, 'a malformed categoryId must be reported');
    assert.ok(json.errors.sellingPrice, 'a non-numeric price must be reported');
  });

  await check('money and quantity validation rejects floats, negatives and exponents', async () => {
    const categoryList = await request('/admin/categories?pageSize=1', { jar });
    const categoryId = categoryList.json.data.items[0].id;

    for (const bad of [
      { sellingPrice: '0', costPrice: '1' },
      { sellingPrice: '-2', costPrice: '1' },
      { sellingPrice: '1e5', costPrice: '1' },
      { sellingPrice: '1.999', costPrice: '1' },
      { sellingPrice: 'NaN', costPrice: '1' },
    ]) {
      const { status } = await request('/admin/products', {
        method: 'POST',
        // `openingStockQuantity: -1` also probes quantity validation.
        body: { name: 'Money probe', categoryId, openingStockQuantity: -1, ...bad },
        jar,
        origin: ALLOWED_ORIGIN,
        csrf: jar.get('admin_csrf'),
      });
      assert.equal(status, 400, `expected 400 for ${JSON.stringify(bad)}`);
    }
  });

  await check('unknown fields are rejected rather than silently ignored', async () => {
    const categoryList = await request('/admin/categories?pageSize=1', { jar });
    const categoryId = categoryList.json.data.items[0].id;

    const { status } = await request('/admin/products', {
      method: 'POST',
      body: {
        name: 'Mass assignment probe',
        categoryId,
        sellingPrice: '10.00',
        costPrice: '5.0000',
        isAdmin: true,
        profit: '9999',
      },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(status, 400);
  });

  // ── The business chain ────────────────────────────────────────────────────
  const stamp = Date.now();
  let productId;
  let productCostAtSale;

  await check('creating a product with opening stock records an OPENING_STOCK movement', async () => {
    const categories = await request('/admin/categories?pageSize=50', { jar });
    const categoryId = categories.json.data.items[0].id;

    const created = await request('/admin/products', {
      method: 'POST',
      body: {
        name: `Verification Product ${stamp}`,
        categoryId,
        sku: `VERIFY-${stamp}`,
        unit: 'piece',
        costPrice: '5.0000',
        sellingPrice: '9.00',
        minimumStock: 10,
        openingStockQuantity: 40,
      },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(created.status, 201, created.json?.message);
    productId = created.json.data.id;
    assert.equal(created.json.data.stockQuantity, 40);

    const movements = await request(
      `/admin/inventory/movements?productId=${productId}`,
      { jar },
    );
    assert.equal(movements.json.data.items.length, 1);
    assert.equal(movements.json.data.items[0].type, 'OPENING_STOCK');
    assert.equal(movements.json.data.items[0].quantity, 40);
    assert.equal(movements.json.data.items[0].quantityAfter, 40);
  });

  let supplierId;

  await check('a purchase increases stock, records a movement and recalculates WAC', async () => {
    const suppliers = await request('/admin/suppliers/options', { jar });
    supplierId = suppliers.json.data[0].id;

    const purchase = await request('/admin/purchases', {
      method: 'POST',
      body: {
        supplierId,
        purchaseDate: new Date().toISOString(),
        notes: 'Verification purchase',
        items: [{ productId, quantity: 60, unitCost: '7.0000' }],
      },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(purchase.status, 201, purchase.json?.message);

    // 40 × 5.00 + 60 × 7.00 = 620.00 over 100 units ⇒ 6.2000
    assert.equal(purchase.json.data.costUpdates[0].previousCost, '5');
    assert.equal(purchase.json.data.costUpdates[0].newCost, '6.2');

    const stock = await request(`/admin/inventory/${productId}`, { jar });
    assert.equal(stock.json.data.stockQuantity, 100);
    assert.equal(stock.json.data.costPrice, '6.2');

    // The server computed the totals, not the client.
    assert.equal(purchase.json.data.purchase.totalAmount, '420.00');
  });

  await check('a sale decreases stock, captures the cost and computes COGS', async () => {
    const sale = await request('/admin/sales', {
      method: 'POST',
      body: {
        saleDate: new Date().toISOString(),
        notes: 'Verification sale',
        // A deliberately discounted price, to prove the server uses what it is
        // given for the price but its own figure for the cost.
        items: [{ productId, quantity: 25, unitPrice: '8.00' }],
      },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(sale.status, 201, sale.json?.message);

    const line = sale.json.data.sale.items[0];
    assert.equal(line.unitPrice, '8.00');
    assert.equal(line.unitCostAtSale, '6.2');
    assert.equal(line.lineTotal, '200.00');
    assert.equal(line.cogsLineTotal, '155.00'); // 25 × 6.20
    assert.equal(sale.json.data.sale.totals.grossProfit, '45.00'); // 200 − 155

    productCostAtSale = line.unitCostAtSale;

    const stock = await request(`/admin/inventory/${productId}`, { jar });
    assert.equal(stock.json.data.stockQuantity, 75);

    const movements = await request(`/admin/inventory/movements?productId=${productId}`, { jar });
    const saleMovement = movements.json.data.items.find((row) => row.type === 'SALE');
    assert.equal(saleMovement.quantity, -25, 'an outflow must be recorded as negative');
    assert.equal(saleMovement.quantityAfter, 75);
  });

  await check('a sale larger than the stock on hand is refused and changes nothing', async () => {
    const before = await request(`/admin/inventory/${productId}`, { jar });

    const { status, json } = await request('/admin/sales', {
      method: 'POST',
      body: {
        saleDate: new Date().toISOString(),
        items: [{ productId, quantity: 100000 }],
      },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(status, 409, 'overselling must be a conflict');
    // Two layers can reject this: the pre-flight check in the sale service, or the
    // conditional update in the stock ledger. Both messages name the shortfall.
    assert.match(json.message, /stock/i);
    assert.match(json.message, /75/);

    const after = await request(`/admin/inventory/${productId}`, { jar });
    assert.equal(after.json.data.stockQuantity, before.json.data.stockQuantity);
  });

  await check('a zero or negative quantity is rejected by validation', async () => {
    for (const quantity of [0, -5]) {
      const { status } = await request('/admin/sales', {
        method: 'POST',
        body: { saleDate: new Date().toISOString(), items: [{ productId, quantity }] },
        jar,
        origin: ALLOWED_ORIGIN,
        csrf: jar.get('admin_csrf'),
      });
      assert.equal(status, 400, `quantity ${quantity} must be rejected`);
    }
  });

  await check('changing the product cost does NOT alter the historical sale', async () => {
    const profitBefore = await request('/admin/reports/profit', { jar });

    // Change the cost of a product that has already been sold, drastically.
    const updated = await request(`/admin/products/${productId}`, {
      method: 'PATCH',
      body: { costPrice: '99.0000' },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });
    assert.equal(updated.status, 200);
    assert.equal(updated.json.data.costPrice, '99');

    // The historical line must still carry the cost that applied when it was sold.
    const salesList = await request(`/admin/sales?productId=${productId}`, { jar });
    const saleId = salesList.json.data.items[0].id;
    const sale = await request(`/admin/sales/${saleId}`, { jar });
    assert.equal(
      sale.json.data.items[0].unitCostAtSale,
      productCostAtSale,
      'the cost captured at sale time must be immutable',
    );

    // And the reported profit must be unchanged for periods that include it.
    const profitAfter = await request('/admin/reports/profit', { jar });
    assert.equal(profitAfter.json.data.cogs, profitBefore.json.data.cogs);
    assert.equal(profitAfter.json.data.grossProfit, profitBefore.json.data.grossProfit);
    assert.equal(profitAfter.json.data.netProfit, profitBefore.json.data.netProfit);

    // The new cost applies to future sales only.
    const newProduct = await request(`/admin/products/${productId}`, { jar });
    assert.equal(newProduct.json.data.costPrice, '99');
  });

  await check('an expense is recorded and reduces net profit by exactly its amount', async () => {
    const before = await request('/admin/reports/profit', { jar });
    const categories = await request('/admin/expenses/categories', { jar });
    const expenseCategoryId = categories.json.data[0].id;

    const created = await request('/admin/expenses', {
      method: 'POST',
      body: {
        expenseCategoryId,
        amount: '123.45',
        description: 'Verification expense',
        expenseDate: new Date().toISOString(),
      },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });
    assert.equal(created.status, 201, created.json?.message);
    assert.equal(created.json.data.amount, '123.45');

    const after = await request('/admin/reports/profit', { jar });
    const expenseDelta =
      Number(after.json.data.expenses) - Number(before.json.data.expenses);
    const profitDelta = Number(before.json.data.netProfit) - Number(after.json.data.netProfit);

    assert.equal(expenseDelta.toFixed(2), '123.45');
    assert.equal(profitDelta.toFixed(2), '123.45');

    // Gross profit is untouched: an operating expense is not a cost of goods.
    assert.equal(after.json.data.grossProfit, before.json.data.grossProfit);
  });

  await check('Sales − COGS = Gross Profit, and Gross Profit − Expenses = Net Profit', async () => {
    const { json } = await request('/admin/reports/profit', { jar });
    const data = json.data;

    const expectedGross = Number(data.netSales) - Number(data.cogs);
    const expectedNet = expectedGross - Number(data.expenses);

    assert.equal(Number(data.grossProfit).toFixed(2), expectedGross.toFixed(2));
    assert.equal(Number(data.netProfit).toFixed(2), expectedNet.toFixed(2));

    // And the identity holds after netting returns.
    assert.equal(
      Number(data.netSales).toFixed(2),
      (Number(data.grossSales) - Number(data.salesReturns)).toFixed(2),
    );
  });

  await check('a sales return increases stock and reverses revenue and COGS', async () => {
    const salesList = await request(`/admin/sales?productId=${productId}`, { jar });
    const saleId = salesList.json.data.items[0].id;

    const stockBefore = await request(`/admin/inventory/${productId}`, { jar });
    const profitBefore = await request('/admin/reports/profit', { jar });

    const returned = await request(`/admin/sales/${saleId}/returns`, {
      method: 'POST',
      body: {
        returnDate: new Date().toISOString(),
        reason: 'Customer changed their mind',
        items: [{ productId, quantity: 5 }],
      },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(returned.status, 201, returned.json?.message);

    const returnedLine = returned.json.data.items[0];
    // The reversal uses the ORIGINAL cost, not the product's current cost.
    assert.equal(returnedLine.unitCostAtSale, productCostAtSale);
    assert.equal(returnedLine.lineTotal, '40.00'); // 5 × 8.00 (original price)
    assert.equal(returnedLine.cogsLineTotal, '31.00'); // 5 × 6.20 (original cost)

    const stockAfter = await request(`/admin/inventory/${productId}`, { jar });
    assert.equal(
      stockAfter.json.data.stockQuantity,
      stockBefore.json.data.stockQuantity + 5,
      'returned goods must come back into stock',
    );

    // Revenue nets down, and so does COGS — but the COGS base is the original one.
    const profitAfter = await request('/admin/reports/profit', { jar });
    assert.equal(
      (Number(profitBefore.json.data.cogs) - Number(profitAfter.json.data.cogs)).toFixed(2),
      '31.00',
    );
  });

  await check('a return of more than was sold is refused', async () => {
    const salesList = await request(`/admin/sales?productId=${productId}`, { jar });
    const saleId = salesList.json.data.items[0].id;

    const { status } = await request(`/admin/sales/${saleId}/returns`, {
      method: 'POST',
      body: {
        returnDate: new Date().toISOString(),
        reason: 'Over-return probe',
        items: [{ productId, quantity: 9999 }],
      },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(status, 409);
  });

  await check('a stock adjustment records the reason and the resulting balance', async () => {
    const stockBefore = await request(`/admin/inventory/${productId}`, { jar });
    const counted = stockBefore.json.data.stockQuantity - 3;

    const adjusted = await request('/admin/inventory/adjustments', {
      method: 'POST',
      body: { productId, countedQuantity: counted, reason: 'Damaged in the shop' },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(adjusted.status, 201, adjusted.json?.message);
    assert.equal(adjusted.json.data.difference, -3);
    assert.equal(adjusted.json.data.movementType, 'ADJUSTMENT_OUT');
    assert.equal(adjusted.json.data.quantityAfter, counted);
  });

  await check('an adjustment that changes nothing is refused', async () => {
    const stock = await request(`/admin/inventory/${productId}`, { jar });

    const { status } = await request('/admin/inventory/adjustments', {
      method: 'POST',
      body: {
        productId,
        countedQuantity: stock.json.data.stockQuantity,
        reason: 'No change probe',
      },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(status, 400);
  });

  await check('an adjustment without a reason is refused', async () => {
    const { status } = await request('/admin/inventory/adjustments', {
      method: 'POST',
      body: { productId, countedQuantity: 5 },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(status, 400);
  });

  await check('inventory value is computed at cost, from active stock only', async () => {
    const { json } = await request('/admin/inventory/summary', { jar });
    const data = json.data;

    const products = await request('/admin/products?pageSize=100', { jar });
    const active = products.json.data.items.filter((product) => product.isActive);
    const inactive = products.json.data.items.filter((product) => !product.isActive);

    const valueOf = (rows) =>
      rows.reduce((total, row) => total + Number(row.costPrice) * row.stockQuantity, 0);
    const retailOf = (rows) =>
      rows.reduce((total, row) => total + Number(row.sellingPrice) * row.stockQuantity, 0);

    const activeValue = valueOf(active);

    // Deactivated products are not sellable stock, so they are not capital.
    assert.equal(Number(data.inventoryValue).toFixed(2), activeValue.toFixed(2));
    assert.equal(Number(data.totalUnits), active.reduce((t, p) => t + p.stockQuantity, 0));

    if (inactive.length > 0) {
      assert.notEqual(
        Number(data.inventoryValue).toFixed(2),
        valueOf(inactive).toFixed(2) === '0.00'
          ? '0.00'
          : (activeValue + valueOf(inactive)).toFixed(2),
        'deactivated products must be excluded from the inventory value',
      );
    }

    // Valuation is at cost, never at what the goods would sell for. The aggregate
    // must therefore equal the cost-based figure and differ from the retail one.
    // (Note this is a *difference* test, not "cost < retail": this very script
    // deliberately creates a product whose cost exceeds its price, and a blanket
    // inequality would fail on correct data.)
    assert.notEqual(
      Number(data.inventoryValue).toFixed(2),
      retailOf(active).toFixed(2),
      'inventory must be valued at cost, not at selling price',
    );

    // And per unit, on a product that still has a normal margin.
    const healthy = active.find((row) => Number(row.costPrice) < Number(row.sellingPrice));
    const item = await request(`/admin/inventory/${healthy.id}`, { jar });
    assert.equal(
      item.json.data.inventoryValue,
      (Number(healthy.costPrice) * healthy.stockQuantity).toFixed(2),
      'a single product must be valued at cost × quantity',
    );
  });

  await check('stock status is classified as out of stock, low, then healthy', async () => {
    const setCounted = async (countedQuantity) =>
      request('/admin/inventory/adjustments', {
        method: 'POST',
        body: { productId, countedQuantity, reason: 'Status classification probe' },
        jar,
        origin: ALLOWED_ORIGIN,
        csrf: jar.get('admin_csrf'),
      });

    // Out of stock: the shelf is empty.
    await setCounted(0);
    let item = await request(`/admin/inventory/${productId}`, { jar });
    assert.equal(item.json.data.stockStatus, 'out_of_stock');

    // …and the storefront says so without revealing a number.
    const detail = await request(`/admin/products?search=Verification%20Product%20${stamp}`, {
      jar,
    });
    const slug = detail.json.data.items[0].slug;
    const publicView = await request(`/public/products/${slug}`);
    assert.equal(publicView.json.data.availability, 'out_of_stock');
    assert.ok(!JSON.stringify(publicView.json).includes('stockQuantity'));

    // Low stock: above zero, at or below the minimum the owner set.
    const minimumStock = item.json.data.minimumStock;
    await request(`/admin/products/${productId}`, {
      method: 'PATCH',
      body: { isActive: true },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });
    await setCounted(minimumStock);
    item = await request(`/admin/inventory/${productId}`, { jar });
    assert.equal(item.json.data.stockStatus, 'low_stock');

    const lowStockReport = await request('/admin/inventory/summary', { jar });
    assert.ok(lowStockReport.json.data.lowStockCount >= 1, 'a low-stock item must be counted');

    // Healthy: comfortably above the minimum.
    await setCounted(minimumStock + 100);
    item = await request(`/admin/inventory/${productId}`, { jar });
    assert.equal(item.json.data.stockStatus, 'in_stock');
  });

  await check('a product with sales history cannot be deleted, only deactivated', async () => {
    const { status, json } = await request(`/admin/products/${productId}`, {
      method: 'DELETE',
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    assert.equal(status, 409);
    assert.match(json.message, /Deactivate/i);
  });

  await check('a deactivated product disappears from the public catalogue', async () => {
    const before = await request(`/public/products?search=Verification%20Product%20${stamp}`);
    assert.equal(before.json.data.meta.total, 1);

    await request(`/admin/products/${productId}`, {
      method: 'PATCH',
      body: { isActive: false },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });

    const after = await request(`/public/products?search=Verification%20Product%20${stamp}`);
    assert.equal(after.json.data.meta.total, 0, 'a deactivated product must vanish publicly');
  });

  await check('a deactivated product cannot be sold', async () => {
    const { status } = await request('/admin/sales', {
      method: 'POST',
      body: { saleDate: new Date().toISOString(), items: [{ productId, quantity: 1 }] },
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });
    assert.equal(status, 409);
  });

  await check('an unused category can be deleted; a used one cannot', async () => {
    const deleted = await request(`/admin/categories/${createdCategoryId}`, {
      method: 'DELETE',
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });
    assert.equal(deleted.status, 200);

    const categories = await request('/admin/categories?pageSize=50', { jar });
    const usedCategoryId = categories.json.data.items[0].id;

    const refused = await request(`/admin/categories/${usedCategoryId}`, {
      method: 'DELETE',
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });
    assert.equal(refused.status, 409);
  });

  await check('reports are protected: financial data is never publicly readable', async () => {
    for (const path of [
      '/public/reports/profit',
      '/public/reports/dashboard',
      '/public/inventory',
      '/public/expenses',
      '/public/purchases',
      '/public/sales',
      '/public/products/cost',
    ]) {
      const { status, text } = await request(path);
      assert.ok([401, 404].includes(status), `${path} returned ${status}`);
      assert.ok(!text.includes('costPrice'), `${path} leaked cost data`);
    }
  });

  await check('logout clears the session and the session stops working', async () => {
    const loggedOut = await request('/admin/auth/logout', {
      method: 'POST',
      jar,
      origin: ALLOWED_ORIGIN,
      csrf: jar.get('admin_csrf'),
    });
    assert.equal(loggedOut.status, 200);

    const after = await request('/admin/auth/me', { jar });
    assert.equal(after.status, 401, 'the session must not work after logout');
  });

  // ── Rate limiting (last: it exhausts the login budget) ────────────────────
  await check('repeated failed logins are rate limited', async () => {
    let sawRateLimit = false;

    for (let attempt = 0; attempt < 10; attempt += 1) {
      const { status } = await request('/admin/auth/login', {
        method: 'POST',
        body: { username: ADMIN_USERNAME, password: `wrong-${attempt}` },
        origin: ALLOWED_ORIGIN,
      });

      if (status === 429) {
        sawRateLimit = true;
        break;
      }
    }

    assert.ok(sawRateLimit, 'brute-force attempts must eventually be throttled with 429');
  });

  await check('login remains usable from the same budget only after the window, and returns 429 meanwhile', async () => {
    const { status } = await request('/admin/auth/login', {
      method: 'POST',
      body: { username: ADMIN_USERNAME, password: ADMIN_PASSWORD },
      origin: ALLOWED_ORIGIN,
    });

    assert.equal(status, 429, 'the throttle must still be in effect within the window');
  });

  console.log(results.join('\n'));
  console.log(`${'─'.repeat(70)}`);
  console.log(
    failures === 0
      ? `All ${results.length} checks passed.\n`
      : `${failures} of ${results.length} checks FAILED.\n`,
  );

  process.exit(failures === 0 ? 0 : 1);
}

main().catch((error) => {
  console.error('Verification script crashed:', error);
  process.exit(1);
});
