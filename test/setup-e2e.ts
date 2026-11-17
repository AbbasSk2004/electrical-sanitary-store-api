/**
 * End-to-end test environment.
 *
 * Runs before any module is imported (`setupFiles`), which matters: `AppModule`
 * validates the environment at import time and would refuse to boot without these
 * values. Nothing here touches the development database — the default target is
 * `store_test`, which `npm run db:test:setup` creates and migrates.
 *
 * These tests write real rows. That is the point: an integration test that mocks
 * the database proves nothing about the transaction and locking behaviour this
 * system depends on.
 */

process.env.NODE_ENV = 'test';

// Never the development database. Override with TEST_DATABASE_URL if needed.
const testDatabaseUrl =
  process.env.TEST_DATABASE_URL ?? 'postgresql://postgres:postgres@127.0.0.1:5432/store_test';
let testDatabase: URL;
try {
  testDatabase = new URL(testDatabaseUrl);
} catch {
  throw new Error('TEST_DATABASE_URL is not a valid PostgreSQL URL.');
}
if (
  !['postgres:', 'postgresql:'].includes(testDatabase.protocol) ||
  !['localhost', '127.0.0.1', '[::1]'].includes(testDatabase.hostname) ||
  !/^[a-zA-Z0-9_]+_(test|restore)$/.test(testDatabase.pathname.slice(1))
) {
  throw new Error(
    'End-to-end tests require a local PostgreSQL database ending in _test or _restore.',
  );
}
process.env.DATABASE_URL = testDatabaseUrl;

// Deliberately random-looking. A human-readable value such as
// "e2e-test-secret-long-enough" is rejected by `validateEnvironment` on purpose —
// the placeholder check exists to stop exactly that shape of value from reaching a
// real deployment, and the e2e suite has to satisfy the same rules production does.
process.env.JWT_SECRET = 'Q7mZ4xR9vB2kL8sT1wN6yH3cF5dP0gJ4aU9eI2oX7qZ3mV8bK4tD1rW6nY';
process.env.JWT_EXPIRES_IN = '1h';

process.env.CORS_ORIGINS = 'http://localhost:3000';
// Supertest uses loopback HTTP. Explicit blanks also override dotenv values;
// deleting them would let a development domain or Secure cookie be reloaded.
process.env.COOKIE_SECURE = 'false';
process.env.COOKIE_SAME_SITE = 'lax';
process.env.COOKIE_DOMAIN = '';

// The suite creates its own admin account, so these are only needed to satisfy
// boot-time validation; they are not the credentials used to sign in.
process.env.ADMIN_USERNAME = 'e2e-owner';
process.env.ADMIN_PASSWORD = 'e2e-owner-password';

// A high login limit: several specs sign in repeatedly, and throttling is covered
// separately (see `scripts/verify-api.mjs`) so it cannot make this suite flaky.
process.env.THROTTLE_LOGIN_TTL_SECONDS = '60';
process.env.THROTTLE_LOGIN_LIMIT = '1000';

// Uploads are optional; leaving Cloudinary unset exercises the disabled path.
process.env.CLOUDINARY_CLOUD_NAME = '';
process.env.CLOUDINARY_API_KEY = '';
process.env.CLOUDINARY_API_SECRET = '';
process.env.REVALIDATE_URL = '';
process.env.REVALIDATE_SECRET = '';

process.env.PORT = '3999';
