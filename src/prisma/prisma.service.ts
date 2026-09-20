import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';

import { withPoolSettings } from './database-url.util';

/**
 * The one and only database client.
 *
 * ## Prisma 7 and the driver adapter
 *
 * Since Prisma 7 the client no longer owns a connection URL: it talks to the
 * database through a driver adapter, here the MariaDB/MySQL driver. That has one
 * practical advantage over the old built-in engine — the connection pool is a
 * normal `mariadb` pool, configured with the same `DATABASE_URL` the Prisma CLI
 * uses for migrations, so there is exactly one source of truth for "which
 * database is this?".
 *
 * ## Why a service at all
 *
 * `PrismaService` exists so Nest's lifecycle hooks can open and close the pool at
 * the right moments, and so services receive the client through dependency
 * injection instead of importing a global. There is deliberately **no repository
 * layer on top of it**: Prisma *is* the data access layer, and wrapping it again
 * would only add indirection.
 *
 * ## TLS: `ssl-mode=REQUIRED` is currently decorative
 *
 * The production `DATABASE_URL` ends in `?ssl-mode=REQUIRED` — the MySQL CLI
 * spelling of "encrypt this connection". The `mariadb` driver does not recognise
 * that key: it maps query parameters to its own option names and looks for an
 * `ssl` option, so `ssl-mode` is parsed and dropped, and the socket is opened in
 * plaintext. Verified against the live database with the installed driver
 * (`mariadb` 3.4.5):
 *
 *   - `?ssl-mode=REQUIRED` (as deployed) → `ssl` undefined, `Ssl_cipher` empty
 *   - `?ssl=true`                        → rejected: `SELF_SIGNED_CERT_IN_CHAIN`
 *   - `ssl: { rejectUnauthorized: false }` → `TLS_AES_256_GCM_SHA384`
 *
 * So the server side offers TLS, the driver never requests it, and the link is
 * unencrypted today. Do **not** "fix" this by appending `ssl=true`: without
 * Aiven's CA certificate the handshake fails, and relaxing to
 * `rejectUnauthorized: false` would encrypt without authenticating the server.
 * The correct fix is a CA-verified TLS option, which the adapter's string form
 * cannot express (it takes either a URL or a `mariadb.PoolConfig`). That means
 * building a config object here with the CA read from a secret — a deliberate,
 * tested deployment change, not a speculative edit, so it is left as the gap
 * this comment records rather than a silent half-fix.
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService) {
    const pool = config.getOrThrow<{
      connectionLimit: number;
      minimumIdle: number;
      connectTimeoutMs: number;
    }>('databasePool');

    super({
      adapter: new PrismaMariaDb(withPoolSettings(config.getOrThrow<string>('databaseUrl'), pool)),
      // `query` logging is deliberately absent: query logs include bound
      // parameters, which contain prices, supplier names and customer notes.
      log: ['warn', 'error'],
    });
  }

  async onModuleInit(): Promise<void> {
    await this.$connect();
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }

  /**
   * Cheap liveness probe used by `GET /api/health`.
   * Verifies the database is reachable, not just that the HTTP process is up.
   */
  async isHealthy(): Promise<boolean> {
    try {
      await this.$queryRaw`SELECT 1`;
      return true;
    } catch {
      return false;
    }
  }
}
