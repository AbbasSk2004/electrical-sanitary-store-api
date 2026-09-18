import request from 'supertest';

import { createHarness, Harness, signIn, TEST_ORIGIN, write } from './harness';

/**
 * The public/admin boundary, verified from the outside.
 *
 * The properties tested here are the ones a mistake would be invisible in
 * development and expensive in production: a cost price on a public endpoint is a
 * competitor's shopping list, and an admin route that forgets its guard is the
 * shop's books left open.
 */

/** Field names that must never appear in a public response, at any depth. */
const FORBIDDEN_PUBLIC_KEYS = [
  'costPrice',
  'cost_price',
  'stockQuantity',
  'stock_quantity',
  'minimumStock',
  'minimum_stock',
  'supplier',
  'suppliers',
  'supplierId',
  'supplierName',
  'purchase',
  'purchases',
  'cogs',
  'cogsAmount',
  'cogsLineTotal',
  'unitCost',
  'unitCostAtSale',
  'profit',
  'grossProfit',
  'netProfit',
  'margin',
  'expense',
  'expenses',
  'movement',
  'movements',
  'referenceId',
  'referenceType',
  'passwordHash',
  'password',
  'admin',
  'admins',
];

function collectKeys(value: unknown, found = new Set<string>()): Set<string> {
  if (Array.isArray(value)) {
    for (const item of value) {
      collectKeys(item, found);
    }
  } else if (value && typeof value === 'object') {
    for (const [key, nested] of Object.entries(value as Record<string, unknown>)) {
      found.add(key);
      collectKeys(nested, found);
    }
  }
  return found;
}

describe('Security boundary (e2e)', () => {
  let harness: Harness;

  beforeAll(async () => {
    harness = await createHarness();
  });

  afterAll(async () => {
    // Defensive: a failed boot leaves `harness` undefined, and the boot failure is
    // the message worth reading.
    if (harness) {
      await harness.close();
    }
  });

  describe('public endpoints carry no private data', () => {
    const publicPaths = [
      '/api/public/settings',
      '/api/public/categories',
      '/api/public/products?pageSize=48',
    ];

    it.each(publicPaths)('%s leaks no cost, stock, supplier or financial field', async (path) => {
      const response = await request(harness.server()).get(path);

      expect(response.status).toBe(200);

      const keys = collectKeys(response.body);
      const leaked = FORBIDDEN_PUBLIC_KEYS.filter((key) => keys.has(key));

      expect(leaked).toEqual([]);
    });

    it('exposes a product detail by slug with only publishable fields', async () => {
      const list = await request(harness.server()).get('/api/public/products?pageSize=1');
      const slug = list.body.data.items[0]?.slug;

      if (!slug) {
        // Nothing is seeded in some environments; the catalogue contract is then
        // covered by the list assertions above.
        return;
      }

      const detail = await request(harness.server()).get(`/api/public/products/${slug}`);
      expect(detail.status).toBe(200);

      const leaked = FORBIDDEN_PUBLIC_KEYS.filter((key) => collectKeys(detail.body).has(key));
      expect(leaked).toEqual([]);

      // The positive contract: a price, an availability label, and images.
      expect(typeof detail.body.data.sellingPrice).toBe('string');
      expect(['available', 'out_of_stock']).toContain(detail.body.data.availability);
    });

    it('never accepts a write from the storefront', async () => {
      // A WhatsApp enquiry must not move stock. The strongest guarantee is that no
      // public write endpoint exists at all.
      for (const path of [
        '/api/public/products',
        '/api/public/categories',
        '/api/public/settings',
        '/api/public/inventory',
        '/api/public/sales',
        '/api/public/purchases',
        '/api/public/expenses',
      ]) {
        const response = await request(harness.server())
          .post(path)
          .set('Origin', TEST_ORIGIN)
          .send({ quantity: -1 });

        expect([401, 403, 404, 405]).toContain(response.status);
      }
    });

    it('does not expose any report through a public path', async () => {
      for (const path of [
        '/api/public/reports/profit',
        '/api/public/reports/inventory',
        '/api/public/reports/dashboard',
        '/api/public/reports/sales',
      ]) {
        const response = await request(harness.server()).get(path);
        expect([401, 404]).toContain(response.status);
      }
    });
  });

  describe('admin endpoints require a session', () => {
    const protectedPaths = [
      '/api/admin/products',
      '/api/admin/categories',
      '/api/admin/suppliers',
      '/api/admin/inventory',
      '/api/admin/inventory/movements',
      '/api/admin/inventory/summary',
      '/api/admin/purchases',
      '/api/admin/sales',
      '/api/admin/expenses',
      '/api/admin/settings',
      '/api/admin/auth/me',
      '/api/admin/reports/profit',
      '/api/admin/reports/sales',
      '/api/admin/reports/dashboard',
    ];

    it.each(protectedPaths)('%s answers 401 without a session', async (path) => {
      const response = await request(harness.server()).get(path);

      expect(response.status).toBe(401);
      expect(response.body).toMatchObject({ success: false, statusCode: 401 });
    });

    it('rejects a tampered session cookie', async () => {
      const session = await signIn(harness);

      // Flip the last character of the JWT signature.
      const lastCharacter = session.sessionToken.slice(-1);
      const tampered = `${session.sessionToken.slice(0, -1)}${lastCharacter === 'a' ? 'b' : 'a'}`;

      const response = await request(harness.server())
        .get('/api/admin/products')
        .set('Cookie', `admin_session=${tampered}`);

      expect(response.status).toBe(401);
    });

    it('rejects a cookie-signed token with a foreign key', async () => {
      // A structurally valid JWT that this server did not sign.
      const forged =
        'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.' +
        'eyJzdWIiOiJhZG1pbiIsInVzZXJuYW1lIjoib3duZXIiLCJpYXQiOjE3MDAwMDAwMDB9.' +
        'ZmFrZXNpZ25hdHVyZWZha2VzaWduYXR1cmVmYWtl';

      const response = await request(harness.server())
        .get('/api/admin/products')
        .set('Cookie', `admin_session=${forged}`);

      expect(response.status).toBe(401);
    });
  });

  describe('login', () => {
    it('returns the same response for a wrong password and an unknown user', async () => {
      const wrongPassword = await request(harness.server())
        .post('/api/admin/auth/login')
        .set('Origin', TEST_ORIGIN)
        .send({ username: 'e2e-owner', password: 'wrong-password' });

      const unknownUser = await request(harness.server())
        .post('/api/admin/auth/login')
        .set('Origin', TEST_ORIGIN)
        .send({ username: 'nobody-here', password: 'wrong-password' });

      expect(wrongPassword.status).toBe(401);
      expect(unknownUser.status).toBe(401);
      expect(wrongPassword.body.message).toBe(unknownUser.body.message);
    });

    it('never returns a password hash', async () => {
      const session = await signIn(harness);
      const me = await session.agent.get('/api/admin/auth/me');

      expect(me.body.data).not.toHaveProperty('passwordHash');
      expect(JSON.stringify(me.body)).not.toContain('$2b$');
    });

    it('sets an HttpOnly session cookie and a readable CSRF cookie', async () => {
      const response = await request(harness.server())
        .post('/api/admin/auth/login')
        .set('Origin', TEST_ORIGIN)
        .send({ username: 'e2e-owner', password: 'e2e-owner-password-value' });

      expect(response.status).toBe(200);

      const setCookies = (response.headers['set-cookie'] ?? []) as unknown as string[];
      const session = setCookies.find((line) => line.startsWith('admin_session='));
      const csrf = setCookies.find((line) => line.startsWith('admin_csrf='));

      expect(session).toBeDefined();
      expect(csrf).toBeDefined();

      // The whole point: the session must not be reachable from JavaScript.
      expect(session).toMatch(/HttpOnly/i);
      expect(session).toMatch(/SameSite=Lax/i);
      expect(session).toMatch(/Path=\//i);

      // The CSRF cookie must be readable, or the double-submit pattern cannot work.
      expect(csrf).not.toMatch(/HttpOnly/i);

      // The token must not be echoed in the body, where any script could read it.
      expect(JSON.stringify(response.body)).not.toContain('admin_session=');
    });

    it('rejects a malformed body rather than coercing it', async () => {
      const response = await request(harness.server())
        .post('/api/admin/auth/login')
        .set('Origin', TEST_ORIGIN)
        .send({ username: 12345, password: { nested: true } });

      expect(response.status).toBe(400);
      expect(response.body.errors).toBeDefined();
    });

    it('clears the session on logout, and the session stops working', async () => {
      const session = await signIn(harness);

      const before = await session.agent.get('/api/admin/auth/me');
      expect(before.status).toBe(200);

      const loggedOut = await write(session, 'post', '/api/admin/auth/logout');
      expect(loggedOut.status).toBe(200);

      const after = await session.agent.get('/api/admin/auth/me');
      expect(after.status).toBe(401);
    });
  });

  describe('CSRF protection', () => {
    it('refuses an authenticated write with no CSRF header', async () => {
      const session = await signIn(harness);

      const response = await session.agent
        .post('/api/admin/categories')
        .set('Origin', TEST_ORIGIN)
        .send({ name: `No CSRF ${harness.unique}` });

      expect(response.status).toBe(403);
      expect(response.body.message).toMatch(/CSRF/i);
    });

    it('refuses a write whose CSRF token does not match the cookie', async () => {
      const session = await signIn(harness);

      const response = await session.agent
        .post('/api/admin/categories')
        .set('Origin', TEST_ORIGIN)
        .set('X-CSRF-Token', 'not-the-real-token')
        .send({ name: `Bad CSRF ${harness.unique}` });

      expect(response.status).toBe(403);
    });

    it('refuses a write from an origin that is not allowed, even with a valid token', async () => {
      const session = await signIn(harness);

      const response = await session.agent
        .post('/api/admin/categories')
        .set('Origin', 'http://evil.example.com')
        .set('X-CSRF-Token', session.csrfToken)
        .send({ name: `Wrong origin ${harness.unique}` });

      expect(response.status).toBe(403);
    });

    it('allows a write that satisfies both checks', async () => {
      const session = await signIn(harness);

      const response = await write(session, 'post', '/api/admin/categories').send({
        name: `Legitimate ${harness.unique}`,
      });

      expect(response.status).toBe(201);
    });

    it('does not require a CSRF token on reads', async () => {
      const session = await signIn(harness);
      const response = await session.agent.get('/api/admin/products');

      expect(response.status).toBe(200);
    });
  });

  describe('CORS', () => {
    it('grants the configured origin, with credentials and no wildcard', async () => {
      const response = await request(harness.server())
        .get('/api/public/settings')
        .set('Origin', TEST_ORIGIN);

      expect(response.headers['access-control-allow-origin']).toBe(TEST_ORIGIN);
      expect(response.headers['access-control-allow-credentials']).toBe('true');
      expect(response.headers['access-control-allow-origin']).not.toBe('*');
    });

    it('offers no CORS permission to a foreign origin', async () => {
      const response = await request(harness.server())
        .get('/api/public/settings')
        .set('Origin', 'http://evil.example.com');

      expect(response.headers['access-control-allow-origin']).toBeUndefined();
    });

    it('does not allow a method that was not listed', async () => {
      const response = await request(harness.server())
        .options('/api/public/products')
        .set('Origin', TEST_ORIGIN)
        .set('Access-Control-Request-Method', 'TRACE');

      // The browser will block the actual request if the method is not granted.
      expect(response.headers['access-control-allow-methods'] ?? '').not.toContain('TRACE');
    });
  });

  describe('input validation is enforced at the edge', () => {
    it('rejects unknown fields instead of ignoring them', async () => {
      const session = await signIn(harness);

      const response = await write(session, 'post', '/api/admin/categories').send({
        name: `Mass assignment ${harness.unique}`,
        isAdmin: true,
        costPrice: '0.01',
      });

      expect(response.status).toBe(400);
      expect(response.body.errors).toBeDefined();
    });

    it('rejects a blank required name', async () => {
      const session = await signIn(harness);

      for (const name of ['', '   ']) {
        const response = await write(session, 'post', '/api/admin/categories').send({ name });
        expect(response.status).toBe(400);
      }
    });

    it('rejects a non-uuid identifier with 400 rather than a database error', async () => {
      const session = await signIn(harness);

      const response = await session.agent.get('/api/admin/categories/not-a-uuid');
      expect(response.status).toBe(400);
    });

    it('rejects an out-of-range page size', async () => {
      const session = await signIn(harness);

      const tooBig = await session.agent.get('/api/admin/products?pageSize=100000');
      expect(tooBig.status).toBe(400);

      const zero = await session.agent.get('/api/admin/products?page=0');
      expect(zero.status).toBe(400);
    });

    it('does not leak a stack trace on an unexpected error', async () => {
      const response = await request(harness.server()).get('/api/admin/products');

      expect(response.status).toBe(401);
      expect(response.body).not.toHaveProperty('stack');
      expect(JSON.stringify(response.body)).not.toContain('at Object.');
    });
  });

  describe('the error envelope mirrors the success envelope', () => {
    it('returns one predictable shape for failures', async () => {
      const response = await request(harness.server()).get('/api/admin/products');

      expect(response.body).toMatchObject({
        success: false,
        statusCode: 401,
      });
      expect(typeof response.body.message).toBe('string');
      expect(typeof response.body.timestamp).toBe('string');
    });

    it('returns one predictable shape for successes', async () => {
      const response = await request(harness.server()).get('/api/public/settings');

      expect(response.body).toMatchObject({ success: true });
      expect(typeof response.body.message).toBe('string');
      expect(response.body.data).toBeDefined();
    });
  });
});
