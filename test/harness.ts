import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { NestExpressApplication } from '@nestjs/platform-express';
import type { Server } from 'node:http';
import request from 'supertest';

import { AppModule } from '../src/app.module';
import { configureApp } from '../src/app.setup';
import { AuthService } from '../src/auth/auth.service';
import { PrismaService } from '../src/prisma/prisma.service';

/**
 * Shared harness for the end-to-end specs.
 *
 * It boots the real application — the same `AppModule` and the same
 * `configureApp` the production entrypoint uses — against the test database, and
 * creates its own owner account. A test that signs in with a fixture it created
 * itself cannot accidentally pass because of state left behind by a seed script.
 */
export const TEST_ORIGIN = 'http://localhost:3000';
export const TEST_ADMIN_USERNAME = 'e2e-owner';
export const TEST_ADMIN_PASSWORD = 'e2e-owner-password-value';

export interface Harness {
  app: INestApplication;
  /** The underlying HTTP server, for supertest. */
  server: () => Server;
  prisma: PrismaService;
  close: () => Promise<void>;
  /** A unique suffix so repeated runs never collide on slugs or SKUs. */
  unique: string;
}

export async function createHarness(): Promise<Harness> {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();

  const app = moduleRef.createNestApplication<NestExpressApplication>({ logger: false });

  configureApp(app, app.get(ConfigService));
  await app.init();

  const prisma = app.get(PrismaService);
  const auth = app.get(AuthService);

  // An owner account with a password this suite knows.
  const passwordHash = await auth.hashPassword(TEST_ADMIN_PASSWORD);
  const existing = await prisma.admin.findUnique({
    where: { username: TEST_ADMIN_USERNAME },
    select: { id: true },
  });

  if (existing) {
    await prisma.admin.update({
      where: { id: existing.id },
      data: { passwordHash, isActive: true },
    });
  } else {
    await prisma.admin.create({
      data: { username: TEST_ADMIN_USERNAME, passwordHash, isActive: true },
    });
  }

  return {
    app,
    server: () => app.getHttpServer(),
    prisma,
    close: async () => {
      await app.close();
    },
    unique: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
  };
}

export interface Session {
  agent: request.Agent;
  /** The double-submit value the client must echo in `X-CSRF-Token`. */
  csrfToken: string;
  /** The raw session JWT, so a spec can prove a tampered one is refused. */
  sessionToken: string;
}

function cookiesFrom(response: request.Response): Map<string, string> {
  const lines = (response.headers['set-cookie'] ?? []) as unknown as string[];
  const cookies = new Map<string, string>();

  for (const line of lines) {
    const [pair] = line.split(';');
    const separator = pair.indexOf('=');
    cookies.set(pair.slice(0, separator).trim(), pair.slice(separator + 1).trim());
  }

  return cookies;
}

/**
 * Sign in through the real endpoint and keep the cookies.
 *
 * `supertest.agent` persists cookies between calls, which is exactly how a browser
 * behaves — so the HttpOnly session cookie and the readable CSRF cookie are
 * exercised the way they are in production.
 */
export async function signIn(harness: Harness): Promise<Session> {
  const agent = request.agent(harness.server());

  const response = await agent
    .post('/api/admin/auth/login')
    .set('Origin', TEST_ORIGIN)
    .send({ username: TEST_ADMIN_USERNAME, password: TEST_ADMIN_PASSWORD });

  if (response.status !== 200) {
    throw new Error(
      `Test sign-in failed with ${response.status}: ${JSON.stringify(response.body)}`,
    );
  }

  const cookies = cookiesFrom(response);
  const csrfToken = cookies.get('admin_csrf');
  const sessionToken = cookies.get('admin_session');

  if (!csrfToken || !sessionToken) {
    throw new Error('Login did not issue both the session and CSRF cookies');
  }

  return { agent, csrfToken, sessionToken };
}

/** A write that satisfies both the CSRF layer and the Origin allow-list. */
export function write(
  session: Session,
  method: 'post' | 'patch' | 'put' | 'delete',
  path: string,
): request.Test {
  return session.agent[method](path)
    .set('Origin', TEST_ORIGIN)
    .set('X-CSRF-Token', session.csrfToken);
}

/** Read a value out of the raw `Set-Cookie` headers of a response. */
export function cookieHeaderValue(response: request.Response, name: string): string | undefined {
  return cookiesFrom(response).get(name);
}
