import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_FILTER, APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';

import { AuthModule } from './auth/auth.module';
import { CategoriesModule } from './categories/categories.module';
import { AllExceptionsFilter } from './common/filters/all-exceptions.filter';
import { AdminAuthGuard } from './common/guards/admin-auth.guard';
import { CsrfGuard } from './common/guards/csrf.guard';
import { ResponseEnvelopeInterceptor } from './common/interceptors/response-envelope.interceptor';
import { HealthModule } from './health/health.module';
import { InventoryModule } from './inventory/inventory.module';
import { ExpensesModule } from './expenses/expenses.module';
import { PrismaModule } from './prisma/prisma.module';
import { ProductsModule } from './products/products.module';
import { PublicModule } from './public/public.module';
import { PublicCacheModule } from './public-cache/public-cache.module';
import { PublicCacheInterceptor } from './public-cache/public-cache.interceptor';
import { PurchasesModule } from './purchases/purchases.module';
import { ReportsModule } from './reports/reports.module';
import { SalesModule } from './sales/sales.module';
import { SettingsModule } from './settings/settings.module';
import { SuppliersModule } from './suppliers/suppliers.module';
import { UploadsModule } from './uploads/uploads.module';
import { loadConfiguration } from './config/configuration';
import { validateEnvironment } from './config/env.validation';

/**
 * The application module — the whole backend in one place.
 *
 * This is a **modular monolith**: one deployable process, one database, and feature
 * modules with clear boundaries between them. Not microservices, not CQRS, not an
 * event bus. A shop with one owner does not need distributed transactions; it needs
 * the stock ledger to be correct, and that is easier to guarantee in one process
 * with one connection pool.
 *
 * ## Cross-cutting concerns are registered here, not repeated
 *
 *   • `ConfigModule` is global and validated at boot — a missing secret stops the
 *     process instead of surfacing as a mysterious 500 later.
 *   • `APP_GUARD` `AdminAuthGuard` protects **every** route unless a handler opts
 *     out with `@Public()`. Default-closed is the only safe direction for an API
 *     that holds the shop's financial data.
 *   • `APP_GUARD` `CsrfGuard` runs next: it checks the request origin and, for
 *     authenticated writes, the double-submit token.
 *   • `APP_FILTER` and `APP_INTERCEPTOR` give every response — success or failure —
 *     one predictable shape.
 *
 * Guard order matters and is the order they are listed: authentication is decided
 * first, so an anonymous request never reaches the CSRF layer.
 */
@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      cache: true,
      load: [loadConfiguration],
      validate: validateEnvironment,
      envFilePath: ['.env.local', '.env'],
    }),

    PrismaModule,
    HealthModule,

    // Authentication must come before anything that reads `req.user`.
    AuthModule,

    // Admin feature modules.
    CategoriesModule,
    ProductsModule,
    InventoryModule,
    SuppliersModule,
    PurchasesModule,
    SalesModule,
    ExpensesModule,
    ReportsModule,
    SettingsModule,
    UploadsModule,

    // Storefront: public routes only, no private data.
    PublicModule,

    // Server-to-server cache revalidation: after a write commits, this API tells
    // the storefront (Next.js on Vercel) to expire its cached public entries. The
    // interceptor runs once per mutating request, using the path-prefix dependency
    // table — never per-service — so the rule is impossible to forget.
    PublicCacheModule,
  ],
  providers: [
    { provide: APP_GUARD, useClass: AdminAuthGuard },
    { provide: APP_GUARD, useClass: CsrfGuard },
    { provide: APP_INTERCEPTOR, useClass: ResponseEnvelopeInterceptor },
    { provide: APP_INTERCEPTOR, useClass: PublicCacheInterceptor },
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
