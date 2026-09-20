/**
 * Runtime environment contract for the API.
 *
 * `loadConfiguration()` turns the validated environment into a single typed
 * object.  Services never read `process.env` directly — they ask `ConfigService`
 * for a namespaced key (see `backend/README.md` → Environment variables), which keeps configuration
 * testable and greppable.
 */

import {
  ALLOWED_IMAGE_MIME_TYPES,
  MAX_IMAGE_UPLOAD_BYTES,
} from '../common/constants/upload.constants';
import { parseDurationToMs } from '../common/utils/duration.util';
import { readEnv, readEnvBool, readEnvInt, readEnvList } from '../common/utils/env.util';

/** The three values `SameSite` accepts. `none` is the cross-site one. */
export const COOKIE_SAME_SITE_VALUES = ['lax', 'strict', 'none'] as const;
export type CookieSameSite = (typeof COOKIE_SAME_SITE_VALUES)[number];

export interface CookieConfig {
  name: string;
  csrfCookieName: string;
  secure: boolean;
  /**
   * How the browser scopes the cookie to "sites".
   *
   * This describes the *deployment*, not the code, which is why it is
   * configuration rather than a constant. `lax` — the default, and the correct
   * value whenever the storefront and this API share a registrable domain
   * (`shop.com` + `api.shop.com`, or two ports on localhost) — withholds the
   * cookie from cross-site requests entirely. When they do *not* share one (a
   * `*.vercel.app` storefront calling a `*.back4app.io` API, say) `lax` means the
   * cookie is never sent and the owner can never stay signed in, so `none` +
   * `Secure` is required instead. See `COOKIE_SAME_SITE` in `.env.example`.
   */
  sameSite: CookieSameSite;
  domain?: string;
  path: string;
  maxAgeMs: number;
}

export interface RevalidationConfig {
  /**
   * Absolute URL of the storefront's revalidation endpoint, e.g.
   * `https://store.example.com/api/revalidate`. Absent only in a deployment that
   * runs no Next.js storefront in front of this API.
   */
  url?: string;
  /** Shared secret presented to that endpoint. Never reaches a browser. */
  secret?: string;
}

export interface JwtConfig {
  secret: string;
  expiresIn: string;
  expiresInMs: number;
}

export interface CloudinaryConfig {
  enabled: boolean;
  cloudName?: string;
  apiKey?: string;
  apiSecret?: string;
}

export interface AppConfiguration {
  nodeEnv: 'development' | 'test' | 'production';
  isProduction: boolean;
  port: number;
  /**
   * Interface the HTTP server binds to.
   *
   * `0.0.0.0` (all interfaces) rather than `localhost`: inside a container a
   * loopback-only listener is unreachable from the platform's router, which is
   * exactly how a deployed API ends up "running but not responding". Development
   * is unaffected — Node already listens on all interfaces when no host is given.
   */
  host: string;
  databaseUrl: string;
  /**
   * Driver connection-pool sizing.
   *
   * Derived from `DATABASE_URL` at runtime by `withPoolSettings`; see
   * `src/prisma/database-url.util.ts` for why the values travel as URL parameters.
   * The product `connectionLimit × instances` must stay comfortably below the
   * database's `max_connections`, which is why the limit is configurable rather
   * than a constant. This deployment runs a single Cloud Run instance
   * (`max-instances=1`), so the ceiling is simply `connectionLimit`.
   */
  databasePool: {
    connectionLimit: number;
    minimumIdle: number;
    connectTimeoutMs: number;
  };
  cors: { origins: string[] };
  jwt: JwtConfig;
  cookie: CookieConfig;
  revalidation: RevalidationConfig;
  loginThrottle: { ttlSeconds: number; limit: number };
  seedAdmin: { username: string; password: string };
  cloudinary: CloudinaryConfig;
  uploads: { maxFileSizeBytes: number; allowedMimeTypes: string[] };
}

/** Admin session cookie name. */
export const SESSION_COOKIE_NAME = 'admin_session';

/**
 * Cookie carrying the CSRF token for the double-submit pattern.
 * Deliberately **not** HttpOnly — the browser has to read it and echo it back
 * in a header.  It holds no authority on its own, so exposing it is safe.
 */
export const CSRF_COOKIE_NAME = 'admin_csrf';

export function loadConfiguration(): AppConfiguration {
  const nodeEnv = (readEnv('NODE_ENV') ?? 'development') as AppConfiguration['nodeEnv'];
  const isProduction = nodeEnv === 'production';

  const expiresIn = readEnv('JWT_EXPIRES_IN') ?? '7d';
  const expiresInMs = parseDurationToMs(expiresIn);

  const cloudName = readEnv('CLOUDINARY_CLOUD_NAME');
  const apiKey = readEnv('CLOUDINARY_API_KEY');
  const apiSecret = readEnv('CLOUDINARY_API_SECRET');

  return {
    nodeEnv,
    isProduction,
    port: Number(process.env.PORT) || readEnvInt('PORT', 3001),
    host: readEnv('HOST') ?? '0.0.0.0',
    databaseUrl: readEnv('DATABASE_URL') as string,
    databasePool: {
      // Five is enough for several concurrent requests. With `max-instances=1`
      // there is exactly one process holding connections, so five is the whole
      // footprint — far below the server's `max_connections`.
      connectionLimit: readEnvInt('DATABASE_POOL_SIZE', 5),
      minimumIdle: readEnvInt('DATABASE_POOL_MIN_IDLE', 1),
      connectTimeoutMs: readEnvInt('DATABASE_CONNECT_TIMEOUT_MS', 10_000),
    },
    cors: {
      // Trailing slashes are stripped so `https://shop.com/` and `https://shop.com`
      // compare equal — an origin never carries a trailing slash.
      origins: readEnvList('CORS_ORIGINS').map((origin) => origin.replace(/\/$/, '')),
    },
    jwt: {
      secret: readEnv('JWT_SECRET') as string,
      expiresIn,
      expiresInMs,
    },
    cookie: {
      name: SESSION_COOKIE_NAME,
      csrfCookieName: CSRF_COOKIE_NAME,
      // `Secure` requires HTTPS. Derived from NODE_ENV unless overridden, which
      // is what you want behind a TLS-terminating proxy.
      secure: readEnvBool('COOKIE_SECURE', isProduction),
      // `lax` works when storefront and API share a registrable domain
      // (e.g. `shop.com` + `api.shop.com`, or two localhost ports). When they do
      // *not* share one — a `*.vercel.app` storefront calling a `*.back4app.io`
      // API — `lax` means the cookie is never sent and the owner can never stay
      // signed in, so `none` + `Secure` is required instead.
      sameSite: (readEnv('COOKIE_SAME_SITE') ?? (isProduction ? 'none' : 'lax')) as CookieSameSite,
      domain: readEnv('COOKIE_DOMAIN'),
      path: '/',
      maxAgeMs: expiresInMs,
    },
    loginThrottle: {
      ttlSeconds: readEnvInt('THROTTLE_LOGIN_TTL_SECONDS', 60),
      limit: readEnvInt('THROTTLE_LOGIN_LIMIT', 5),
    },
    seedAdmin: {
      username: readEnv('ADMIN_USERNAME') ?? '',
      password: readEnv('ADMIN_PASSWORD') ?? '',
    },
    cloudinary: {
      enabled: Boolean(cloudName && apiKey && apiSecret),
      cloudName,
      apiKey,
      apiSecret,
    },
    uploads: {
      maxFileSizeBytes: MAX_IMAGE_UPLOAD_BYTES,
      allowedMimeTypes: ALLOWED_IMAGE_MIME_TYPES,
    },
    revalidation: {
      url: readEnv('REVALIDATE_URL'),
      secret: readEnv('REVALIDATE_SECRET'),
    },
  };
}
