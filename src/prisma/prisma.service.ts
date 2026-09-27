import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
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
/**
 * The slice of a Prisma error that carries the driver adapter's own message.
 *
 * Typed structurally rather than imported: it is not part of Prisma's public
 * error surface, so this is a best-effort read with a safe fallback below.
 */
interface DriverAdapterError {
  meta?: { driverAdapterError?: { cause?: { originalMessage?: string } } };
}

@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  /**
   * Boot-time connection budget.
   *
   * A managed database that has been idle can be asleep when the API starts, and
   * can take longer than a single pool acquisition to wake. Five attempts five
   * seconds apart give a cold start about a minute to answer before the process
   * refuses to boot — which is the correct outcome: an API that cannot reach its
   * database has nothing useful to serve, and failing at deploy time is far
   * cheaper to notice than failing per request.
   *
   * Worst case is `CONNECT_ATTEMPTS × acquireTimeout + 4 × delay`, so it scales
   * with `acquireTimeout`: at the driver default of 10s that is ~70 seconds, and
   * at the 60s recommended for a free tier it is ~5 minutes. Lower
   * `CONNECT_ATTEMPTS` if failing fast on a genuine outage matters more than
   * maximum patience with a cold start.
   */
  private static readonly CONNECT_ATTEMPTS = 5;
  private static readonly CONNECT_RETRY_DELAY_MS = 5_000;

  private readonly logger = new Logger(PrismaService.name);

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

  /**
   * Opens the pool, retrying while the database is still waking up.
   *
   * `$connect()` alone is deliberately not treated as proof of life. The MariaDB
   * adapter's capability probe catches its own failure, so `$connect()` resolves
   * even against a host that refuses every connection — verified against a dead
   * endpoint, which it reports as success. A real round trip is what actually
   * fails, and therefore what is worth retrying; without it this loop would be
   * dead code and the first request after boot would carry the error instead.
   */
  async onModuleInit(): Promise<void> {
    for (let attempt = 1; attempt <= PrismaService.CONNECT_ATTEMPTS; attempt++) {
      try {
        await this.$connect();
        await this.$queryRaw`SELECT 1`;
        return;
      } catch (error) {
        if (attempt === PrismaService.CONNECT_ATTEMPTS) {
          this.logger.error(
            `Database unreachable after ${PrismaService.CONNECT_ATTEMPTS} attempts.`,
          );
          throw error;
        }

        const reason = PrismaService.describe(error);

        this.logger.warn(
          `Database might be sleeping, retrying in ${
            PrismaService.CONNECT_RETRY_DELAY_MS / 1000
          } seconds... (attempt ${attempt}/${PrismaService.CONNECT_ATTEMPTS}: ${reason})`,
        );

        await new Promise((resolve) => setTimeout(resolve, PrismaService.CONNECT_RETRY_DELAY_MS));
      }
    }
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

  /**
   * The informative line from a Prisma connection error.
   *
   * Prisma wraps the driver's failure in a paragraph whose first lines are blank
   * and then name the query — all noise in a boot log, and taking the first line
   * verbatim yields an empty string. The adapter's own message is the part that
   * says *why*: `pool timeout: … (active=0 idle=0)` when the database never
   * answered, or `connect ECONNREFUSED` when nothing is listening at all.
   */
  private static describe(error: unknown): string {
    const cause = (error as DriverAdapterError | null)?.meta?.driverAdapterError?.cause
      ?.originalMessage;

    if (typeof cause === 'string' && cause !== '') {
      return cause.split('\n')[0];
    }

    if (error instanceof Error) {
      return error.message.split('\n').find((line) => line.trim() !== '') ?? error.message;
    }

    return String(error);
  }
}
