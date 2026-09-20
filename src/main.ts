import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';

import { AppModule } from './app.module';
import { configureApp } from './app.setup';

/**
 * Starts the API.
 *
 * All configuration lives in `configureApp` (see `src/app.setup.ts`) so the
 * end-to-end tests run the identical pipeline. This file only decides on the
 * logger, binds the port, and says something useful on startup.
 */
async function bootstrap(): Promise<void> {
  const logger = new Logger('Bootstrap');

  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger:
      process.env.NODE_ENV === 'production'
        ? ['error', 'warn', 'log']
        : ['error', 'warn', 'log', 'debug'],
  });

  const config = app.get(ConfigService);
  configureApp(app, config);

  const port = config.getOrThrow<number>('port');
  const host = config.getOrThrow<string>('host');
  const isProduction = config.getOrThrow<boolean>('isProduction');
  const corsOrigins = config.getOrThrow<string[]>('cors.origins');

  // Bound to `host` (0.0.0.0 by default), not to loopback: a container that only
  // listens on 127.0.0.1 is unreachable from the platform's reverse proxy.
  await app.listen(port, host);

  logger.log(
    `API listening on http://${host}:${port}/api (${config.getOrThrow<string>('nodeEnv')})`,
  );
  if (!isProduction) {
    logger.log(`API documentation: http://localhost:${port}/api/docs`);
  }
  logger.log(`Allowed CORS origins: ${corsOrigins.join(', ') || '(none configured)'}`);
}

void bootstrap();
