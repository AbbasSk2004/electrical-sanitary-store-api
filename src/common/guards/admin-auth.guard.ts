import { ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';
import { Observable } from 'rxjs';

import { IS_PUBLIC_KEY } from '../decorators/public.decorator';

/**
 * The gate in front of the whole admin API.
 *
 * Registered as a global `APP_GUARD`, which means **every** endpoint requires a
 * valid admin session unless it explicitly opts out with `@Public()`.  The
 * direction of that default matters: a developer adding a new admin endpoint
 * cannot accidentally forget to protect it.
 *
 * Frontend route guards are a UX affordance, not security. This guard is the
 * security boundary — the API answers 401 on its own, with no help from the
 * browser.
 *
 * The session token is read **only** from the HttpOnly cookie (see
 * `AdminJwtStrategy`), never from an `Authorization` header, so there is exactly
 * one place a token can come from and no way for client JavaScript to supply one.
 */
@Injectable()
export class AdminAuthGuard extends AuthGuard('admin-jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  override canActivate(
    context: ExecutionContext,
  ): boolean | Promise<boolean> | Observable<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);

    if (isPublic) {
      return true;
    }

    // Delegates to passport, which returns 401 (UnauthorizedException) when the
    // cookie is missing, malformed, signed with the wrong key, or expired.
    return super.canActivate(context);
  }
}
