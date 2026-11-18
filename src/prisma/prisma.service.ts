import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaPg } from '@prisma/adapter-pg';
import { PrismaClient } from '@prisma/client';

import { postgresPoolConfig } from './database-url.util';

/** One PostgreSQL pool per process, shared through Nest dependency injection. */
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
  private static readonly READINESS_TIMEOUT_MS = 3_000;

  private readonly logger = new Logger(PrismaService.name);
  private readinessQuery?: Promise<boolean>;

  constructor(config: ConfigService) {
    const pool = config.getOrThrow<{
      connectionLimit: number;
      minimumIdle: number;
      connectTimeoutMs: number;
    }>('databasePool');

    super({
      adapter: new PrismaPg(
        postgresPoolConfig(
          config.getOrThrow<string>('databaseUrl'),
          pool,
          config.get<string>('databaseSslCaFile'),
          config.get<string>('databaseSslCaPem'),
        ),
      ),
      // `query` logging is deliberately absent: query logs include bound
      // parameters, which contain prices, supplier names and customer notes.
      log: [],
    });
  }

  /**
   * Opens the pool, retrying while the database is still waking up.
   *
   * Confirm a real round trip so startup and the health endpoint use the same
   * definition of database availability.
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

        this.logger.warn(
          `Database might be sleeping, retrying in ${
            PrismaService.CONNECT_RETRY_DELAY_MS / 1000
          } seconds... (attempt ${attempt}/${PrismaService.CONNECT_ATTEMPTS})`,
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
   * A bounded readiness check, sharing at most one in-flight probe per process.
   * The transaction contains only SELECT 1. Its acquisition/execution budgets
   * also limit database work; the outer deadline covers an unresponsive driver.
   * Keep an unfinished probe shared after a timeout so repeated health checks
   * cannot consume every connection while PostgreSQL is unavailable.
   */
  async isReady(): Promise<boolean> {
    if (!this.readinessQuery) {
      const query = this.$transaction(
        async (database) => {
          await database.$queryRaw`SELECT 1`;
          return true;
        },
        { maxWait: 1_000, timeout: 2_000 },
      ).catch(() => false);

      this.readinessQuery = query;
      void query.then(() => {
        if (this.readinessQuery === query) {
          this.readinessQuery = undefined;
        }
      });
    }

    let deadline: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.readinessQuery,
        new Promise<boolean>((resolve) => {
          deadline = setTimeout(() => resolve(false), PrismaService.READINESS_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(deadline);
    }
  }
}
