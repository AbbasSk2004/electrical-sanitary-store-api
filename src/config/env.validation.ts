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

const MIN_JWT_SECRET_LENGTH = 32;

const REQUIRED_VARIABLES = [
  'DATABASE_URL',
  'JWT_SECRET',
  'CORS_ORIGINS',
] as const;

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
