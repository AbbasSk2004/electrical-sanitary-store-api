import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';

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
 */
@Injectable()
export class PrismaService extends PrismaClient implements OnModuleInit, OnModuleDestroy {
  constructor(config: ConfigService) {
    super({
      adapter: new PrismaMariaDb(config.getOrThrow<string>('databaseUrl')),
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
