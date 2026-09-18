import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';

import { SKIP_CSRF_KEY } from '../decorators/skip-csrf.decorator';
import { CsrfGuard } from './csrf.guard';

const ALLOWED_ORIGIN = 'http://localhost:3000';
const CSRF_COOKIE = 'admin_csrf';

/**
 * The CSRF layer is the one control standing between an HttpOnly session cookie and
 * a malicious page on another site, so it is tested against the specific attacks it
 * exists to stop rather than only the happy path.
 */
describe('CsrfGuard', () => {
  const reflector = { getAllAndOverride: jest.fn() } as unknown as Reflector;
  const config = {
    getOrThrow: jest.fn((key: string) => {
      if (key === 'cors.origins') return [ALLOWED_ORIGIN];
      if (key === 'cookie.csrfCookieName') return CSRF_COOKIE;
      throw new Error(`unexpected config key: ${key}`);
    }),
  } as unknown as ConfigService;

  let guard: CsrfGuard;

  const contextFor = (
    method: string,
    headers: Record<string, string | undefined> = {},
    cookies: Record<string, string> = {},
  ): ExecutionContext =>
    ({
      switchToHttp: () => ({
        getRequest: () => ({ method, headers, cookies }) as unknown as Request,
      }),
      getHandler: () => 'handler',
      getClass: () => 'class',
    }) as unknown as ExecutionContext;

  beforeEach(() => {
    jest.clearAllMocks();
    (reflector.getAllAndOverride as jest.Mock).mockReturnValue(false);
    guard = new CsrfGuard(reflector, config);
  });

  describe('safe methods', () => {
    it.each(['GET', 'HEAD', 'OPTIONS'])('lets %s through without any token', (method) => {
      expect(guard.canActivate(contextFor(method))).toBe(true);
    });

    it('does not require an Origin header on a read', () => {
      expect(guard.canActivate(contextFor('GET', {}))).toBe(true);
    });
  });

  describe('origin allow-list', () => {
    // A POST that is expected to pass the origin check must also carry a matching
    // double-submit pair, otherwise the guard correctly rejects it for that
    // reason instead — which is what these tests are isolating.
    const validWrite = (headers: Record<string, string | undefined>) => ({
      ...headers,
      'x-csrf-token': 'token',
    });

    it('accepts an allowed origin', () => {
      expect(
        guard.canActivate(
          contextFor('POST', validWrite({ origin: ALLOWED_ORIGIN }), { [CSRF_COOKIE]: 'token' }),
        ),
      ).toBe(true);
    });

    it('rejects an origin that is not on the list', () => {
      expect(() =>
        guard.canActivate(
          contextFor('POST', validWrite({ origin: 'http://evil.example.com' }), {
            [CSRF_COOKIE]: 'token',
          }),
        ),
      ).toThrow(ForbiddenException);
    });

    it('rejects a look-alike origin', () => {
      // The classic bypass attempt: a host that starts with the allowed value.
      expect(() =>
        guard.canActivate(
          contextFor('DELETE', validWrite({ origin: 'http://localhost:3000.evil.example.com' }), {
            [CSRF_COOKIE]: 'token',
          }),
        ),
      ).toThrow(ForbiddenException);
    });

    it('rejects a different port on the allowed host', () => {
      expect(() =>
        guard.canActivate(
          contextFor('POST', validWrite({ origin: 'http://localhost:3001' }), {
            [CSRF_COOKIE]: 'token',
          }),
        ),
      ).toThrow(ForbiddenException);
    });

    it('rejects a scheme downgrade of an allowed host', () => {
      expect(() =>
        guard.canActivate(
          contextFor('POST', validWrite({ origin: 'http://shop.example.com' }), {
            [CSRF_COOKIE]: 'token',
          }),
        ),
      ).toThrow(ForbiddenException);
    });

    it('falls back to Referer when Origin is absent', () => {
      expect(
        guard.canActivate(
          contextFor('POST', validWrite({ referer: `${ALLOWED_ORIGIN}/admin/products` }), {
            [CSRF_COOKIE]: 'token',
          }),
        ),
      ).toBe(true);

      expect(() =>
        guard.canActivate(
          contextFor('POST', validWrite({ referer: 'http://evil.example.com/admin/products' }), {
            [CSRF_COOKIE]: 'token',
          }),
        ),
      ).toThrow(ForbiddenException);
    });

    it('rejects an unparseable Referer rather than ignoring it', () => {
      expect(() =>
        guard.canActivate(
          contextFor('POST', validWrite({ referer: 'not a url' }), { [CSRF_COOKIE]: 'token' }),
        ),
      ).toThrow(ForbiddenException);
    });

    it('allows a request with neither Origin nor Referer, which cannot be a browser CSRF', () => {
      expect(
        guard.canActivate(contextFor('POST', validWrite({}), { [CSRF_COOKIE]: 'token' })),
      ).toBe(true);
    });
  });

  describe('double-submit token', () => {
    it('accepts a matching header and cookie', () => {
      expect(
        guard.canActivate(
          contextFor(
            'POST',
            { origin: ALLOWED_ORIGIN, 'x-csrf-token': 'abc123' },
            { [CSRF_COOKIE]: 'abc123' },
          ),
        ),
      ).toBe(true);
    });

    it('rejects a request with no CSRF header (the core CSRF attack shape)', () => {
      expect(() =>
        guard.canActivate(
          contextFor('POST', { origin: ALLOWED_ORIGIN }, { [CSRF_COOKIE]: 'abc123' }),
        ),
      ).toThrow(ForbiddenException);
    });

    it('rejects a mismatched token', () => {
      expect(() =>
        guard.canActivate(
          contextFor(
            'PATCH',
            { origin: ALLOWED_ORIGIN, 'x-csrf-token': 'guessed' },
            { [CSRF_COOKIE]: 'abc123' },
          ),
        ),
      ).toThrow(ForbiddenException);
    });

    it('rejects a token of the correct length but wrong content', () => {
      // Length alone must never be accepted.
      expect(() =>
        guard.canActivate(
          contextFor(
            'POST',
            { origin: ALLOWED_ORIGIN, 'x-csrf-token': 'abd123' },
            { [CSRF_COOKIE]: 'abc123' },
          ),
        ),
      ).toThrow(ForbiddenException);
    });

    it('rejects a request with no cookie even if a header is supplied', () => {
      expect(() =>
        guard.canActivate(
          contextFor('POST', { origin: ALLOWED_ORIGIN, 'x-csrf-token': 'abc123' }, {}),
        ),
      ).toThrow(ForbiddenException);
    });

    it('accepts the token that arrives as an array header', () => {
      expect(
        guard.canActivate(
          contextFor(
            'POST',
            { origin: ALLOWED_ORIGIN, 'x-csrf-token': ['abc123'] as unknown as string },
            { [CSRF_COOKIE]: 'abc123' },
          ),
        ),
      ).toBe(true);
    });
  });

  describe('@SkipCsrf', () => {
    it('waives the token check but still enforces the origin', () => {
      (reflector.getAllAndOverride as jest.Mock).mockImplementation(
        (key: string) => key === SKIP_CSRF_KEY,
      );

      expect(guard.canActivate(contextFor('POST', { origin: ALLOWED_ORIGIN }))).toBe(true);

      expect(() =>
        guard.canActivate(contextFor('POST', { origin: 'http://evil.example.com' })),
      ).toThrow(ForbiddenException);
    });
  });
});
