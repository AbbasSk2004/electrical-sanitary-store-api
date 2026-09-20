import { BadRequestException, INestApplication, Logger, ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestExpressApplication } from '@nestjs/platform-express';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import cookieParser from 'cookie-parser';
import helmet from 'helmet';

import { flattenValidationErrors } from './common/pipes/validation-errors.util';
import { requestContextMiddleware } from './common/middleware/request-context.middleware';

/** Bodies are small: a purchase note, a reason, a product description. */
const JSON_BODY_LIMIT = '1mb';

/**
 * Everything that turns a Nest application into *this* API.
 *
 * Kept out of `main.ts` for one specific reason: the end-to-end tests boot the
 * application themselves, and if they configured it separately they would be
 * testing a differently-wired server than the one that actually runs in
 * production. With this function, `main.ts` and the tests apply byte-for-byte the
 * same middleware, pipes and documentation, so a passing test means something.
 *
 * The order of the middleware is deliberate:
 *
 *   1. **helmet** — security headers before anything can respond.
 *   2. **request context** — a correlation id and an access-log line for every
 *      request, registered before the guards so even a rejected request is logged.
 *   3. **cookie-parser** — the session arrives in a cookie, so it must be parsed
 *      before any guard reads it.
 *   4. **CORS** — an origin that is not on the list never gets a permissive header,
 *      so a browser cannot read a response from a page on another site.
 *   5. **validation** — every body and query is checked and stripped of unknown
 *      properties before a handler sees it.
 *
 * ## CORS and credentials
 *
 * `credentials: true` is required for the browser to attach the session cookie,
 * and that combination forbids a wildcard origin: the browser rejects
 * `Access-Control-Allow-Origin: *` with credentials, and rightly so — it would let
 * any site read authenticated responses. The allow-list comes from `CORS_ORIGINS`.
 * A non-matching origin gets `callback(null, false)`, meaning no CORS header at
 * all, and the browser refuses to hand the response to the calling page.
 * State-changing requests are additionally rejected with 403 by `CsrfGuard`, which
 * is the server-side half of the same defence.
 */
export function configureApp(app: NestExpressApplication, config: ConfigService): void {
  const logger = new Logger('Bootstrap');
  const isProduction = config.getOrThrow<boolean>('isProduction');
  const corsOrigins = config.getOrThrow<string[]>('cors.origins');

  app.use(
    helmet({
      // The API serves JSON, not HTML — except for the Swagger UI, which is
      // disabled in production. A strict default CSP is therefore safe, and it is
      // relaxed only where the docs need inline assets.
      contentSecurityPolicy: isProduction ? undefined : false,
      // Product images are served by the image host, so responses from this API
      // must be consumable cross-origin.
      crossOriginResourcePolicy: { policy: 'cross-origin' },
      crossOriginEmbedderPolicy: false,
    }),
  );

  // First, so every later layer — including a guard that rejects the request —
  // is logged with a correlation id, and the response always carries one.
  app.use(requestContextMiddleware);

  // Must run before the guards: they read `req.cookies`.
  app.use(cookieParser());

  app.enableCors({
    origin: (origin, callback) => {
      // No Origin header: a non-browser client (curl, a test, server-to-server).
      // Such a client is not subject to the same-origin policy, so there is nothing
      // for CORS to protect here.
      if (!origin || corsOrigins.includes(origin)) {
        callback(null, true);
        return;
      }

      logger.warn(`Blocked a request from a non-allowed origin: ${origin}`);
      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token'],
    maxAge: 600,
  });

  app.useBodyParser('json', { limit: JSON_BODY_LIMIT });
  app.useBodyParser('urlencoded', { limit: JSON_BODY_LIMIT, extended: true });

  app.setGlobalPrefix('api');

  app.useGlobalPipes(
    new ValidationPipe({
      // Strip anything not declared in the DTO: an unknown field can never reach a
      // service, which closes off mass assignment as a class of bug.
      whitelist: true,
      // ...and reject the request outright, so a client sending `isAdmin` learns it
      // is not accepted instead of having it silently dropped.
      forbidNonWhitelisted: true,
      transform: true,
      transformOptions: { enableImplicitConversion: false },
      validationError: { target: false, value: false },
      exceptionFactory: (errors) =>
        new BadRequestException({
          message: 'فشل التحقق من صحة البيانات',
          errors: flattenValidationErrors(errors),
        }),
    }),
  );

  app.enableShutdownHooks();

  // API docs are a development tool. In production they would publish the exact
  // shape of every admin endpoint — including which ones exist — to anyone who
  // guessed the URL. `backend/README.md` is the reference instead.
  if (!isProduction) {
    const document = SwaggerModule.createDocument(
      app,
      new DocumentBuilder()
        .setTitle('Store Management API')
        .setDescription(
          [
            'API for a single-owner electrical & sanitary retail store.',
            '',
            '**Public endpoints** (`/api/public/*`) require no authentication and expose',
            'no cost prices, stock levels, supplier data or financial figures.',
            '',
            '**Admin endpoints** (`/api/admin/*`) require the `admin_session` cookie, which',
            'is issued by `/api/admin/auth/login` and is HttpOnly. State-changing requests',
            'must also echo the `admin_csrf` cookie in the `X-CSRF-Token` header.',
          ].join('\n'),
        )
        .setVersion('1.0')
        .addCookieAuth('admin_session', {
          type: 'apiKey',
          in: 'cookie',
          description:
            'Admin session cookie, issued by POST /api/admin/auth/login. Use the login ' +
            'endpoint in this UI first; the browser will then attach it automatically.',
        })
        .build(),
    );

    SwaggerModule.setup('api/docs', app, document, {
      swaggerOptions: { persistAuthorization: true, withCredentials: true },
    });
  }
}

/** Type helper so the setup can be applied to a plain `INestApplication` too. */
export type ConfigurableApp = INestApplication & NestExpressApplication;
