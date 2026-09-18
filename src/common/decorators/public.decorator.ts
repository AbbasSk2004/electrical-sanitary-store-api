import { SetMetadata } from '@nestjs/common';

export const IS_PUBLIC_KEY = 'isPublic';

/**
 * Marks a route as reachable without an admin session.
 *
 * Authentication is applied **globally** (see `AdminAuthGuard` registered as an
 * `APP_GUARD`), so a new endpoint is protected by default and this decorator is
 * an explicit, reviewable opt-out.  That is the fail-safe direction: forgetting
 * to protect a route leaks nothing, while forgetting to mark a public route
 * simply returns 401.
 *
 * Only ever use it on `/api/public/*` handlers.
 */
export const Public = () => SetMetadata(IS_PUBLIC_KEY, true);
