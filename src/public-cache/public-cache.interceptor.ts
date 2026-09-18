import { CallHandler, ExecutionContext, Injectable, NestInterceptor } from '@nestjs/common';
import { Request } from 'express';
import { Observable, tap } from 'rxjs';

import { publicDependenciesForAdminPath } from './public-cache.constants';
import { PublicCacheService } from './public-cache.service';

/** Only these can change a row. A read can never make anything stale. */
const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

/**
 * Expires the storefront cache after a write that succeeded.
 *
 * ## Why an interceptor rather than a call in each service
 *
 * This is the *one* ownership point for public invalidation. Putting the call in
 * each service would mean the same decision written a dozen times — once per
 * create/update/delete on products, categories, settings, sales, purchases and
 * inventory — and a rule that is easy to forget on the next endpoint someone adds.
 * Here it is made once, from the request's own path, using the table in
 * `public-cache.constants.ts`.
 *
 * ## Why it cannot invalidate after a failure
 *
 * `tap` fires on the handler's `next` notification, which is only reached when the
 * handler *returned* — and for every write in this API that means the transaction
 * has already committed. A rejected write emits on `error` instead, so nothing is
 * invalidated; a caller who failed to save never makes the storefront refresh.
 *
 * The call itself is `void`: it is dispatched and not awaited, so the admin's
 * response is not held open by a cache purge, and a storefront that is down cannot
 * turn a successful save into an error.
 */
@Injectable()
export class PublicCacheInterceptor implements NestInterceptor {
  constructor(private readonly publicCache: PublicCacheService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<Request>();

    if (!MUTATING_METHODS.has(request.method)) {
      return next.handle();
    }

    const tags = publicDependenciesForAdminPath(request.path);

    if (tags.length === 0) {
      // Suppliers, expenses, credentials, uploads — nothing a customer can see.
      return next.handle();
    }

    return next.handle().pipe(
      tap({
        next: () => this.publicCache.revalidate(tags, request.path),
      }),
    );
  }
}
