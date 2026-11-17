/**
 * Environment validation.
 *
 * Registered through `ConfigModule.forRoot({ validate })`, so it runs **before**
 * the application starts serving traffic.  A missing or malformed variable makes
 * the process exit immediately with a single consolidated message instead of
 * failing later in a confusing way.
 *
 * There are deliberately **no fallbacks** for required values: a server that is
 * misconfigured must refuse to boot rather than silently run with a default
 * secret or a wildcard origin.
 */

import { parseDurationToMs } from '../common/utils/duration.util';
import { postgresPoolConfig } from '../prisma/database-url.util';
import { COOKIE_SAME_SITE_VALUES } from './configuration';

const MIN_JWT_SECRET_LENGTH = 32;

const REQUIRED_VARIABLES = ['DATABASE_URL', 'JWT_SECRET', 'CORS_ORIGINS'] as const;

const CLOUDINARY_KEYS = [
  'CLOUDINARY_CLOUD_NAME',
  'CLOUDINARY_API_KEY',
  'CLOUDINARY_API_SECRET',
] as const;

/**
 * Values with no place to fail safely: a wrong default is worse than a crash.
 *
 * Stored lower-case and compared against a lower-cased secret. Comparing a
 * lower-cased secret against an upper-case needle silently never matches — which
 * is exactly the kind of "the guard was there but did nothing" bug that lets a
 * placeholder secret reach production.
 */
const FORBIDDEN_SECRET_PLACEHOLDERS = [
  'placeholder',
  'changeme',
  'change-me',
  'secret',
  'password',
];

/**
 * Cookie safety rules that only bind in production.
 *
 * A `Secure` cookie is the one thing standing between the shop's session token
 * and anyone on the same network, so production must not be bootable with it
 * explicitly disabled. Local HTTP development is untouched: `Secure` would mean
 * the browser discards the cookie over `http://localhost`, so the environment
 * check is what keeps the strictness from breaking `npm run start:dev`.
 */
function describeValue(value: unknown): string {
  if (typeof value === 'string') {
    return value;
  }
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint') {
    return value.toString();
  }
  return JSON.stringify(value) ?? 'undefined';
}

function validateCookies(env: Record<string, unknown>): string[] {
  const errors: string[] = [];
  const isProduction = env.NODE_ENV === 'production';

  // Mirrors `loadConfiguration`: unset derives from NODE_ENV.
  let secure = isProduction;

  if (env.COOKIE_SECURE !== undefined) {
    const normalized = describeValue(env.COOKIE_SECURE).toLowerCase();
    if (normalized === 'true' || normalized === 'false') {
      secure = normalized === 'true';
    } else {
      errors.push(
        `  • COOKIE_SECURE must be "true" or "false" (got "${describeValue(env.COOKIE_SECURE)}").`,
      );
    }
  }

  if (isProduction && secure === false) {
    errors.push(
      '  • COOKIE_SECURE=false is not allowed in production: the session cookie would travel ' +
        'over plain HTTP. Leave it unset to derive Secure from NODE_ENV, or set it to true.',
    );
  }

  if (env.COOKIE_SAME_SITE !== undefined) {
    const sameSite = describeValue(env.COOKIE_SAME_SITE).toLowerCase();

    if (!COOKIE_SAME_SITE_VALUES.includes(sameSite as (typeof COOKIE_SAME_SITE_VALUES)[number])) {
      errors.push(
        `  • COOKIE_SAME_SITE must be one of ${COOKIE_SAME_SITE_VALUES.join(', ')} (got "${describeValue(env.COOKIE_SAME_SITE)}").`,
      );
    } else if (sameSite === 'none' && !secure) {
      errors.push(
        '  • COOKIE_SAME_SITE=none requires a Secure cookie — browsers reject SameSite=None ' +
          'without it. Set COOKIE_SECURE=true.',
      );
    }
  }

  return errors;
}

/**
 * Pool sizing is a correctness constraint, not a preference: the product of
 * `connectionLimit` and the number of running instances must stay below the
 * database's `max_connections`, or connections start being refused under load.
 */
function validatePool(env: Record<string, unknown>): string[] {
  const errors: string[] = [];

  const positive = [
    ['DATABASE_POOL_SIZE', 5],
    ['DATABASE_CONNECT_TIMEOUT_MS', 10_000],
  ] as const;

  for (const [name] of positive) {
    if (env[name] === undefined) {
      continue;
    }
    const value = Number(env[name]);
    if (!Number.isInteger(value) || value < 1) {
      errors.push(`  • ${name} must be a positive integer (got "${describeValue(env[name])}").`);
    } else if (name === 'DATABASE_POOL_SIZE' && value > 5) {
      errors.push('  • DATABASE_POOL_SIZE must not exceed 5 per process on the Aiven Free plan.');
    }
  }

  if (env.DATABASE_POOL_MIN_IDLE !== undefined) {
    const minIdle = Number(env.DATABASE_POOL_MIN_IDLE);
    if (!Number.isInteger(minIdle) || minIdle < 0) {
      errors.push(
        `  • DATABASE_POOL_MIN_IDLE must be a non-negative integer (got "${describeValue(env.DATABASE_POOL_MIN_IDLE)}").`,
      );
    } else if (
      Number.isInteger(Number(env.DATABASE_POOL_SIZE ?? 5)) &&
      minIdle > Number(env.DATABASE_POOL_SIZE ?? 5)
    ) {
      errors.push('  • DATABASE_POOL_MIN_IDLE cannot exceed DATABASE_POOL_SIZE.');
    }
  }

  return errors;
}

function validateDatabase(env: Record<string, unknown>): string[] {
  if (env.DATABASE_URL === undefined) return [];
  const errors: string[] = [];
  try {
    const config = postgresPoolConfig(
      describeValue(env.DATABASE_URL),
      { connectionLimit: 5, minimumIdle: 0, connectTimeoutMs: 10_000 },
      env.DATABASE_SSL_CA_FILE === undefined ? undefined : describeValue(env.DATABASE_SSL_CA_FILE),
      env.DATABASE_SSL_CA_PEM === undefined ? undefined : describeValue(env.DATABASE_SSL_CA_PEM),
    );
    const url = new URL(config.connectionString!);
    if (!url.hostname || !url.pathname.slice(1)) {
      errors.push('  • DATABASE_URL must name a PostgreSQL host and database.');
    }
  } catch {
    errors.push(
      '  • DATABASE_URL must be a valid PostgreSQL URL. Remote databases require ' +
        'sslmode=verify-full and exactly one valid CA certificate from DATABASE_SSL_CA_PEM, ' +
        'DATABASE_SSL_CA_FILE or sslrootcert.',
    );
  }
  return errors;
}

export function validateEnvironment(raw: Record<string, unknown>): Record<string, unknown> {
  const errors: string[] = [];

  // Blank strings (`FOO=`) mean "not provided". They are removed rather than set
  // to `undefined`, because `Object.assign(process.env, { FOO: undefined })`
  // stores the literal string "undefined" — a classic Node.js trap.
  const env: Record<string, unknown> = { ...raw };
  for (const [key, value] of Object.entries(env)) {
    if (typeof value === 'string' && value.trim() === '') {
      delete env[key];
    }
  }

  for (const variable of REQUIRED_VARIABLES) {
    if (env[variable] === undefined) {
      errors.push(`  • ${variable} is required but was not provided.`);
    }
  }

  const jwtSecret = env.JWT_SECRET as string | undefined;
  if (jwtSecret !== undefined) {
    const lowercaseSecret = jwtSecret.toLowerCase();

    if (jwtSecret.length < MIN_JWT_SECRET_LENGTH) {
      errors.push(
        `  • JWT_SECRET must be at least ${MIN_JWT_SECRET_LENGTH} characters (got ${jwtSecret.length}).`,
      );
    }
    if (lowercaseSecret.includes('placeholder')) {
      errors.push('  • JWT_SECRET looks like a placeholder. Generate a real random value.');
    }
    if (FORBIDDEN_SECRET_PLACEHOLDERS.some((needle) => lowercaseSecret.includes(needle))) {
      errors.push(
        '  • JWT_SECRET contains a placeholder-looking word. Generate a real random value with: ' +
          "node -e \"console.log(require('crypto').randomBytes(48).toString('base64url'))\"",
      );
    }
  }

  const port = env.PORT === undefined ? 3001 : Number(env.PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    errors.push(`  • PORT must be an integer between 1 and 65535 (got "${String(env.PORT)}").`);
  }

  if (env.CORS_ORIGINS !== undefined) {
    const origins = (env.CORS_ORIGINS as string)
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);

    if (origins.length === 0) {
      errors.push('  • CORS_ORIGINS must list at least one origin, e.g. https://store.example.com');
    }
    for (const origin of origins) {
      if (origin === '*') {
        errors.push(
          '  • CORS_ORIGINS must not contain "*" — credentialed requests cannot use a wildcard origin.',
        );
        continue;
      }
      try {
        const parsed = new URL(origin);
        if (parsed.origin !== origin.replace(/\/$/, '')) {
          errors.push(
            `  • CORS_ORIGINS entry "${origin}" must be a bare origin (scheme://host[:port]) with no path.`,
          );
        }
      } catch {
        errors.push(`  • CORS_ORIGINS entry "${origin}" is not a valid URL origin.`);
      }
    }
  }

  if (env.JWT_EXPIRES_IN !== undefined) {
    try {
      parseDurationToMs(env.JWT_EXPIRES_IN as string);
    } catch (error) {
      errors.push(`  • JWT_EXPIRES_IN is invalid: ${(error as Error).message}`);
    }
  }

  const configuredCloudinaryKeys = CLOUDINARY_KEYS.filter((key) => env[key] !== undefined);
  if (
    configuredCloudinaryKeys.length > 0 &&
    configuredCloudinaryKeys.length < CLOUDINARY_KEYS.length
  ) {
    const missing = CLOUDINARY_KEYS.filter((key) => env[key] === undefined);
    errors.push(
      `  • Cloudinary is partially configured. Either provide all of ${CLOUDINARY_KEYS.join(', ')} ` +
        `or none of them. Missing: ${missing.join(', ')}.`,
    );
  }

  errors.push(...validateCookies(env));
  errors.push(...validatePool(env));
  errors.push(...validateDatabase(env));

  if (errors.length > 0) {
    throw new Error(
      [
        '',
        '════════════════════════════════════════════════════════════════════',
        ' FATAL: invalid environment configuration — the API cannot start.',
        '════════════════════════════════════════════════════════════════════',
        ...errors,
        '',
        ' Review backend/.env.example, then update backend/.env (local) or the',
        ' deployment environment variables, and start the API again.',
        '════════════════════════════════════════════════════════════════════',
        '',
      ].join('\n'),
    );
  }

  return env;
}
