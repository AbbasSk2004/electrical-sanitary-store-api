import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { Request } from 'express';

import { SKIP_CSRF_KEY } from '../decorators/skip-csrf.decorator';
import { timingSafeEqualStrings } from '../utils/crypto.util';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * CSRF protection for the cookie-based session.
 *
 * ## Why this is needed
 *
 * The session JWT lives in an HttpOnly cookie, so it is attached automatically
 * by the browser to *any* request aimed at this API — including one triggered by
 * a page on an attacker's site.  HttpOnly protects the token from being *read*;
 * it does nothing to stop the token from being *used*.  Without a second check,
 * `evil.com` could silently POST to `/api/admin/products`.
 *
 * ## The two layers applied here
 *
 * 1. **Origin allow-list.** Every browser sends `Origin` with a cross-origin
 *    write, and with same-origin non-GET requests. If it is present and not in
 *    `CORS_ORIGINS`, the request is rejected. A missing `Origin` means the client
 *    is not a browser (curl, a test, a server) and therefore cannot be the victim
 *    of a CSRF attack.
 *
 * 2. **Double-submit token.** Login issues a random token in a
 *    **JS-readable** cookie (`admin_csrf`) *and* the client echoes it back in the
 *    `X-CSRF-Token` header. An attacker on another origin can cause the cookie to
 *    be sent but — because of the same-origin policy and the strict CORS config —
 *    can neither read the cookie nor set a custom header on a credentialed
 *    request. Mismatch => rejected.
 *
 * The comparison is constant-time so a guess cannot be refined by timing.
 *
 * SameSite=Lax on the session cookie is a third, complementary layer: it stops
 * the cookie travelling on cross-site POSTs at all in modern browsers. It is
 * never *relied* on alone, because older browsers and some embedded webviews
 * behave differently.
 */
@Injectable()
export class CsrfGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService,
  ) {}

  canActivate(context: ExecutionContext): boolean {
    const request = context.switchToHttp().getRequest<Request>();

    // Reads are not state-changing and must stay cacheable and linkable.
    if (!MUTATING_METHODS.has(request.method)) {
      return true;
    }

    this.assertTrustedOrigin(request);

    const skipTokenCheck = this.reflector.getAllAndOverride<boolean>(SKIP_CSRF_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (!skipTokenCheck) {
      this.assertCsrfToken(request);
    }

    return true;
  }

  private assertTrustedOrigin(request: Request): void {
    const allowedOrigins = this.config.getOrThrow<string[]>('cors.origins');
    const origin = request.headers.origin;

    if (origin) {
      if (!allowedOrigins.includes(origin)) {
        throw new ForbiddenException('مصدر الطلب غير مسموح');
      }
      return;
    }

    // Fall back to Referer for the rare client that omits Origin.
    const referer = request.headers.referer;
    if (referer) {
      let refererOrigin: string;
      try {
        refererOrigin = new URL(referer).origin;
      } catch {
        throw new ForbiddenException('مصدر الإحالة غير مسموح');
      }
      if (!allowedOrigins.includes(refererOrigin)) {
        throw new ForbiddenException('مصدر الإحالة غير مسموح');
      }
    }
  }

  private assertCsrfToken(request: Request): void {
    const cookieName = this.config.getOrThrow<string>('cookie.csrfCookieName');
    const cookies = request.cookies as Record<string, string> | undefined;
    const cookieToken = cookies?.[cookieName];

    const headerValue = request.headers['x-csrf-token'];
    const headerToken = Array.isArray(headerValue) ? headerValue[0] : headerValue;

    if (!cookieToken || !headerToken || !timingSafeEqualStrings(cookieToken, headerToken)) {
      throw new ForbiddenException('رمز الحماية (CSRF) مفقود أو غير صالح');
    }
  }
}
