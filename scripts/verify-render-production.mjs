#!/usr/bin/env node
/**
 * Read-only migration smoke checks. Never creates or updates business records.
 * Cache invalidation is opt-in and expires only the existing public tags.
 * A signed, five-minute test cookie exercises authorization without a login write.
 * Browser/deployment evidence is reported separately; this is not a deletion gate.
 *
 * From backend/, for the unchanged production baseline:
 * node scripts/verify-render-production.mjs --mode baseline \
 *   --api https://store-backend-1075263690538.us-central1.run.app \
 *   --site https://skaiki-store.vercel.app \
 *   --env-yaml backups/cloud-run-postgresql-preview.txt --invalidate
 * Use --mode render and the verified Render origin after deployment.
 * Alternatively --env accepts an ignored dotenv file containing actual runtime values.
 */
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash, randomBytes } from 'node:crypto';
import { performance } from 'node:perf_hooks';

const require = createRequire(import.meta.url);
const { Pool } = require('pg');
const { sign } = require('jsonwebtoken');
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const runStartedAt = new Date().toISOString();
const options = {};
for (let i = 2; i < process.argv.length; i++) {
  const name = process.argv[i];
  if (name === '--invalidate') options.invalidate = true;
  else if (name === '--inspect-cutover') options.inspectCutover = true;
  else if (['--mode', '--api', '--compare-api', '--site', '--env', '--env-yaml'].includes(name)) {
    options[name.slice(2)] = process.argv[++i];
  } else throw new Error('Unknown option. See the script header for usage.');
}

function origin(value, label) {
  const parsed = new URL(value);
  if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.search || parsed.hash || parsed.pathname !== '/') {
    throw new Error(`${label} must be an HTTPS origin without credentials, path or query.`);
  }
  return parsed.origin;
}
if (!['baseline', 'render'].includes(options.mode)) throw new Error('--mode baseline|render is required.');
const api = origin(options.api, '--api');
const site = origin(options.site, '--site');
const compareApi = options['compare-api'] ? origin(options['compare-api'], '--compare-api') : undefined;
if (options.mode === 'render' && !new URL(api).hostname.endsWith('.onrender.com')) {
  throw new Error('Render verification requires the actual onrender.com service origin.');
}
if (Boolean(options.env) === Boolean(options['env-yaml'])) {
  throw new Error('Provide exactly one private --env or --env-yaml runtime configuration file.');
}

const source = await readFile(resolve(root, options.env || options['env-yaml']), 'utf8');
const env = options.env
  ? require('dotenv').parse(source)
  : Object.fromEntries(
      require('js-yaml').load(source).spec.template.spec.containers[0].env
        .filter((entry) => Object.hasOwn(entry, 'value'))
        .map((entry) => [entry.name, String(entry.value)]),
    );
// Reuse the actual application transport policy, including CA and hostname checks.
require('ts-node').register({ transpileOnly: true, project: resolve(root, 'tsconfig.json') });
const { postgresPoolConfig } = require(resolve(root, 'src/prisma/database-url.util.ts'));

const results = [];
const times = [];
const cacheObservations = [];
let clientAssetInspection;
let sitemapInvalidationWindow;
let lastApiRequestCompletedAt;
function record(name, status, details) {
  results.push({ name, status, ...(details ? { details } : {}) });
  console.log(`${status}: ${name}${details ? ` (${details})` : ''}`);
}
function assert(condition, description = 'Unexpected response contract') {
  if (!condition) {
    const error = new Error(description);
    error.name = 'SmokeContractError';
    throw error;
  }
}
async function check(name, run) {
  try { await run(); record(name, 'PASSED'); }
  catch (error) {
    // Error messages from drivers, URLs and responses can contain private values.
    const code = String(error?.cause?.code || error?.code || '');
    const safeCode = /^[A-Z0-9_]{1,32}$/.test(code) ? `; code ${code}` : '';
    const kind = error?.name === 'SmokeContractError' ? 'Response contract failed'
      : ['TimeoutError', 'AbortError'].includes(error?.name) ? 'Request timed out'
      : error?.name === 'SmokeTransportError' ? 'Network transport failed'
      : /^\d{5}$/.test(code) ? 'Database query failed'
      : 'Connection or configuration check failed';
    record(name, 'FAILED', `${kind}${safeCode}; private response not logged`);
  }
}
async function request(base, path, init = {}) {
  const startedAt = new Date().toISOString();
  const started = performance.now();
  let response;
  try {
    response = await fetch(`${base}${path}`, {
      ...init, redirect: 'error', signal: AbortSignal.timeout(90_000),
    });
  } catch (cause) {
    const error = new Error('HTTP transport failed', { cause });
    error.name = 'SmokeTransportError';
    error.code = cause?.cause?.code || cause?.code;
    throw error;
  }
  const text = await response.text();
  const completedAt = new Date().toISOString();
  if (base === api) lastApiRequestCompletedAt = completedAt;
  times.push({ origin: base, path: path.split('?')[0], status: response.status, ms: Math.round(performance.now() - started), startedAt, completedAt });
  let json;
  try { json = JSON.parse(text); } catch { /* HTML/XML/image checks do not need JSON. */ }
  return { response, text, json, data: json?.data };
}
function good(result) {
  assert(result.response.status === 200 && result.json?.success === true);
  return result.data;
}
const fingerprint = (value) => createHash('sha256').update(value).digest('hex');
const htmlText = (value) => value.replaceAll('&amp;', '&').replaceAll('&lt;', '<').replaceAll('&gt;', '>').replaceAll('&quot;', '"').replaceAll('&#x27;', "'");
let admin;
let pool;
await check('PostgreSQL SELECT 1 in a read-only transaction with verified TLS', async () => {
  const config = postgresPoolConfig(env.DATABASE_URL, { connectionLimit: 1, minimumIdle: 0, connectTimeoutMs: 15_000 }, env.DATABASE_SSL_CA_FILE || undefined, env.DATABASE_SSL_CA_PEM || undefined);
  assert(config.ssl?.rejectUnauthorized === true, 'Strict remote TLS required');
  pool = new Pool({ ...config, statement_timeout: 5_000, query_timeout: 8_000 });
  const client = await pool.connect();
  try {
    await client.query('BEGIN READ ONLY');
    assert((await client.query('SELECT 1 AS ready')).rows[0].ready === 1);
    // Only this minimal identity stays in memory to test the existing JWT mechanism.
    admin = (await client.query('SELECT id, username FROM admins WHERE is_active = true ORDER BY id LIMIT 1')).rows[0];
    await client.query('ROLLBACK');
  } finally { client.release(); }
});
if (pool) await pool.end();

await check('Backend health response reports connected PostgreSQL', async () => {
  const health = good(await request(api, '/api/health'));
  assert(health.status === 'ok' && health.database === 'connected');
});
if (options.mode === 'render') {
  await check('Render readiness returns 200 after a real database query', async () => {
    const ready = good(await request(api, '/api/ready'));
    assert(ready.status === 'ok' && ready.database === 'connected');
  });
} else {
  record('New readiness endpoint deployed on Render', 'PENDING VERIFICATION', 'Baseline is the unchanged Cloud Run service');
}
await check('Credentialed CORS permits the exact Vercel origin', async () => {
  const { response } = await request(api, '/api/health', { headers: { Origin: site } });
  assert(response.status === 200 && response.headers.get('access-control-allow-origin') === site && response.headers.get('access-control-allow-credentials') === 'true');
});
await check('Credentialed CORS rejects an untrusted origin', async () => {
  const { response } = await request(api, '/api/health', { headers: { Origin: 'https://untrusted.invalid' } });
  assert(response.headers.get('access-control-allow-origin') !== 'https://untrusted.invalid');
});
for (const path of ['/api/admin/auth/me', '/api/admin/reports/inventory']) {
  await check(`Protected route rejects missing credentials: ${path}`, async () => {
    assert((await request(api, path)).response.status === 401);
  });
}

let products;
let categories;
let product;
await check('Public products and pagination contract', async () => {
  products = good(await request(api, '/api/public/products?page=1&pageSize=2'));
  assert(Array.isArray(products.items) && products.items.length > 0 && products.meta.page === 1 && products.meta.pageSize === 2);
  product = products.items[0];
});
await check('Public category list', async () => {
  categories = good(await request(api, '/api/public/categories'));
  assert(Array.isArray(categories) && categories.length > 0);
});
await check('Prices, availability and public-field privacy', async () => {
  assert(products?.items.every((item) => /^\d+\.\d{2}$/.test(item.sellingPrice) && ['available', 'out_of_stock'].includes(item.availability) && !['costPrice', 'stockQuantity', 'minimumStock', 'supplierId'].some((field) => Object.hasOwn(item, field))));
});
await check('Product detail agrees with its list item', async () => {
  assert(product);
  const detail = good(await request(api, `/api/public/products/${encodeURIComponent(product.slug)}`));
  assert(detail.id === product.id && detail.sellingPrice === product.sellingPrice && detail.availability === product.availability && Array.isArray(detail.images));
});
await check('Category detail and category-filtered catalogue', async () => {
  assert(product?.category && categories?.some((item) => item.id === product.category.id));
  const category = product.category;
  const detail = good(await request(api, `/api/public/categories/${encodeURIComponent(category.slug)}`));
  assert(detail.id === category.id);
  const list = good(await request(api, `/api/public/products?categorySlug=${encodeURIComponent(category.slug)}&pageSize=2`));
  assert(Array.isArray(list.items) && list.items.some((item) => item.id === product.id) && list.items.every((item) => item.category?.id === category.id));
});
await check('Second page preserves pagination metadata', async () => {
  const page = good(await request(api, '/api/public/products?page=2&pageSize=2'));
  assert(page.meta.page === 2 && page.meta.pageSize === 2 && page.meta.total === products?.meta.total && page.items.every((item) => !products.items.some((first) => first.id === item.id)));
});
await check('Search finds an existing product', async () => {
  assert(product);
  const search = good(await request(api, `/api/public/products?search=${encodeURIComponent(product.name.slice(0, 120))}&pageSize=48`));
  assert(search.items.some((item) => item.id === product.id));
});
await check('At least one existing public product image responds', async () => {
  let imageUrl = products?.items.find((item) => item.primaryImageUrl)?.primaryImageUrl;
  if (!imageUrl) {
    const imageCandidates = good(await request(api, '/api/public/products?page=1&pageSize=48'));
    imageUrl = imageCandidates.items.find((item) => item.primaryImageUrl)?.primaryImageUrl;
  }
  assert(imageUrl);
  const image = await fetch(imageUrl, { signal: AbortSignal.timeout(30_000) });
  assert(image.status === 200 && image.headers.get('content-type')?.startsWith('image/'));
  await image.body?.cancel();
});
if (compareApi) {
  await check('Render public catalogue values match the current Cloud Run baseline (first 48 records)', async () => {
    const path = '/api/public/products?page=1&pageSize=48';
    const current = good(await request(api, path));
    const baseline = good(await request(compareApi, path));
    assert(JSON.stringify(current) === JSON.stringify(baseline));
  });
  await check('Render public categories match the current Cloud Run baseline', async () => {
    const baseline = good(await request(compareApi, '/api/public/categories'));
    assert(JSON.stringify(categories) === JSON.stringify(baseline));
  });
}

let cookie;
if (admin && env.JWT_SECRET) {
  cookie = `admin_session=${sign({ sub: admin.id, username: admin.username }, env.JWT_SECRET, { expiresIn: 300 })}`;
  await check('Backend accepts the existing signed-cookie authentication mechanism', async () => {
    const me = good(await request(api, '/api/admin/auth/me', { headers: { Cookie: cookie } }));
    assert(me.id === admin.id);
  });
  await check('Missing CSRF cookie is restored securely by auth/me', async () => {
    const me = await request(api, '/api/admin/auth/me', { headers: { Cookie: cookie } });
    const cookies = me.response.headers.getSetCookie();
    assert(cookies.some((value) => /^admin_csrf=/.test(value) && /; Secure/i.test(value) && /; SameSite=None/i.test(value)));
  });
  const period = '?from=2026-11-18T00%3A00%3A00.000Z&to=2026-11-18T23%3A59%3A59.999Z';
  for (const path of ['/api/admin/reports/inventory', `/api/admin/reports/profit${period}`, `/api/admin/reports/sales${period}`]) {
    await check(`Authenticated read-only report responds: ${path.split('?')[0]}`, async () => {
      assert(good(await request(api, path, { headers: { Cookie: cookie } })) !== undefined);
    });
  }
  await check('Vercel same-origin admin proxy accepts the session cookie', async () => {
    const me = good(await request(site, '/api/admin/auth/me', { headers: { Cookie: cookie } }));
    assert(me.id === admin.id);
  });
  await check('Logout clears session cookies without changing business data', async () => {
    const logout = await request(api, '/api/admin/auth/logout', { method: 'POST', headers: { Origin: site, Cookie: cookie } });
    assert(good(logout).signedOut === true && logout.response.headers.getSetCookie().some((value) => /^admin_session=;/.test(value) && /Expires=Thu, 01 Jan 1970/i.test(value)));
  });
} else record('Authenticated reads and cookie behavior', 'PENDING VERIFICATION', 'Private runtime credentials or active admin unavailable');

let sitemapBefore;
let storefrontHtml;
await check('Vercel storefront home and listing respond', async () => {
  const home = await request(site, '/');
  storefrontHtml = home.text;
  assert(home.response.status === 200 && (await request(site, '/products')).response.status === 200);
});
await check('Vercel product page contains the existing product name', async () => {
  assert(product);
  const page = await request(site, `/products/${encodeURIComponent(product.slug)}`);
  assert(page.response.status === 200 && htmlText(page.text).includes(product.name));
});
await check('Vercel category page responds', async () => {
  assert(categories?.length && (await request(site, `/categories/${encodeURIComponent(categories[0].slug)}`)).response.status === 200);
});
await check('Sitemap contains the exact production origin and existing product', async () => {
  const sitemap = await request(site, '/sitemap.xml');
  assert(sitemap.response.status === 200 && /<urlset\b/.test(sitemap.text) && sitemap.text.includes(site) && (sitemap.text.includes(encodeURIComponent(product.slug)) || sitemap.text.includes(product.slug)));
  sitemapBefore = fingerprint(sitemap.text);
});
await check('Revalidation rejects invalid credentials', async () => {
  const invalid = await request(site, '/api/revalidate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Revalidate-Secret': randomBytes(24).toString('hex') }, body: JSON.stringify({ tags: ['products'] }) });
  assert(invalid.response.status === 403);
});
async function observeCaches(phase) {
  for (const path of ['/categories', '/sitemap.xml', '/contact']) {
    if (phase === 'before') await request(site, path);
    const result = await request(site, path);
    assert(result.response.status === 200);
    const observed = { phase, path, status: result.response.status };
    for (const header of ['x-vercel-cache', 'x-nextjs-cache', 'cache-control', 'age', 'etag']) {
      observed[header] = result.response.headers.get(header);
    }
    cacheObservations.push(observed);
    console.log(JSON.stringify({ cacheObservation: observed }));
  }
}
if (options.inspectCutover) {
  await check('Vercel public API proxy serves catalogue and preserves the unique request ID', async () => {
    const requestId = 'render-cutover-20261118-proxy';
    const result = await request(site, '/api/public/products?page=1&pageSize=2', { headers: { 'X-Request-ID': requestId } });
    assert(JSON.stringify(good(result)) === JSON.stringify(products) && result.response.headers.get('x-request-id') === requestId);
  });
  await check('Observed production JavaScript contains no backend hosts or retired API environment names', async () => {
    assert(storefrontHtml);
    const sources = [...new Set([...storefrontHtml.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)].map((match) => match[1]))];
    assert(sources.length > 0);
    const findings = [];
    let bytes = 0;
    for (const source of sources) {
      const assetUrl = new URL(source.replaceAll('&amp;', '&'), site);
      assert(assetUrl.origin === site && assetUrl.pathname.startsWith('/_next/static/'));
      const result = await request(site, assetUrl.pathname + assetUrl.search);
      assert(result.response.status === 200);
      bytes += Buffer.byteLength(result.text);
      const patterns = ['store-backend-1075263690538.us-central1.run.app', 'skaiki-store-backend.onrender.com', 'NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_BACKEND_URL'];
      for (const pattern of patterns) if (result.text.includes(pattern)) findings.push({ path: assetUrl.pathname, pattern });
    }
    clientAssetInspection = { assets: sources.length, bytes, findings };
    assert(findings.length === 0);
  });
  await check('Categories, sitemap and contact respond with recorded pre-invalidation cache headers', async () => observeCaches('before'));
}
if (options.invalidate) {
  const expectedDestination = `${site}/api/revalidate`;
  await check('Backend revalidation destination targets the production Vercel endpoint', async () => {
    assert(env.REVALIDATE_URL === expectedDestination && env.REVALIDATE_SECRET?.length > 0);
  });
  await check('Authenticated existing product/category tag invalidation succeeds', async () => {
    assert(env.REVALIDATE_URL === expectedDestination && env.REVALIDATE_SECRET);
    const valid = await request(site, '/api/revalidate', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Revalidate-Secret': env.REVALIDATE_SECRET }, body: JSON.stringify({ tags: ['products', 'categories'] }) });
    assert(valid.response.status === 200 && JSON.stringify(valid.json?.revalidated) === JSON.stringify(['products', 'categories']));
    sitemapInvalidationWindow = { invalidationCompletedAt: times.at(-1).completedAt };
  });
  await check('Product page and sitemap remain valid after tag invalidation', async () => {
    // Fetch XML first so a backend sitemap read can be correlated with this
    // precise request window, before another page warms shared category data.
    const sitemap = await request(site, '/sitemap.xml');
    sitemapInvalidationWindow = {
      ...sitemapInvalidationWindow,
      firstSitemapRequestStartedAt: times.at(-1).startedAt,
      firstSitemapRequestCompletedAt: times.at(-1).completedAt,
      firstSitemapCache: sitemap.response.headers.get('x-vercel-cache'),
      firstSitemapAge: sitemap.response.headers.get('age'),
      firstSitemapEtag: sitemap.response.headers.get('etag'),
    };
    console.log(JSON.stringify({ sitemapInvalidationWindow }));
    const page = await request(site, `/products/${encodeURIComponent(product.slug)}`);
    assert(page.response.status === 200 && htmlText(page.text).includes(product.name) && sitemap.response.status === 200 && fingerprint(sitemap.text) === sitemapBefore);
  });
  if (options.inspectCutover) {
    await check('Categories, sitemap and contact respond with recorded post-invalidation cache headers', async () => observeCaches('after'));
  }
  record('Data regeneration and unaffected cache entries independently proven', 'PENDING VERIFICATION', 'Unchanged-data requests verify content availability, not internal cache hit/miss provenance');
} else record('Authenticated on-demand invalidation', 'PENDING VERIFICATION', 'Use --invalidate for the safe existing-data test');

if (options.inspectCutover) {
  await check('Final direct Render catalogue request marks the end of smoke traffic', async () => {
    const requestId = 'render-cutover-20261118-last';
    const result = await request(api, '/api/public/products?page=1&pageSize=1', { headers: { 'X-Request-ID': requestId } });
    assert(good(result).items.length === 1 && result.response.headers.get('x-request-id') === requestId);
  });
}

record('Real password login and browser cookie retention', 'PENDING VERIFICATION', 'Signed-cookie reads do not exercise password login or browser policy');
record('Backend mutation triggers execute after catalogue writes', 'PENDING VERIFICATION', 'No production business records were changed; verify interceptor with isolated tests');
record('Production Render origin, deployed SHA and 86400-second cache configuration', 'PENDING VERIFICATION', 'Requires hosting/deployment evidence; local source is insufficient');
record('Render Free plan, memory, CPU, startup and natural cold start', 'PENDING VERIFICATION', 'Requires Render dashboard and measured deployment/runtime observations');
record('Backups, monitoring and Cloud Run retirement acceptance', 'PENDING VERIFICATION', 'Requires independent infrastructure checks');

const summary = {
  mode: options.mode, api, site, startedAt: runStartedAt, checkedAt: new Date().toISOString(),
  passed: results.filter((item) => item.status === 'PASSED').length,
  failed: results.filter((item) => item.status === 'FAILED').length,
  pending: results.filter((item) => item.status === 'PENDING VERIFICATION').length,
  businessRecordsModified: false, loginPerformed: false,
  note: 'HTTP and database checks only; not full production acceptance or permission to delete Cloud Run.',
  results, responseTimes: times, cacheObservations, clientAssetInspection, sitemapInvalidationWindow,
  apiTiming: (() => {
    const sorted = times.filter((sample) => sample.origin === api).map((sample) => sample.ms).sort((a, b) => a - b);
    return { samples: sorted.length, minMs: sorted[0], medianMs: sorted[Math.floor(sorted.length / 2)], maxMs: sorted.at(-1), lastRequestCompletedAt: lastApiRequestCompletedAt };
  })(),
};
const outputDirectory = resolve(root, 'backups/render-migration');
await mkdir(outputDirectory, { recursive: true });
const output = resolve(outputDirectory, `smoke-${options.mode}-${Date.now()}.safe.json`);
await writeFile(output, `${JSON.stringify(summary, null, 2)}\n`, { flag: 'wx' });
console.log(JSON.stringify({ passed: summary.passed, failed: summary.failed, pending: summary.pending, apiTiming: summary.apiTiming, report: output }));
process.exitCode = summary.failed ? 1 : (options.mode === 'render' && summary.pending ? 2 : 0);
