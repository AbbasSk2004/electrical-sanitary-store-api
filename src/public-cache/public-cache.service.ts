import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import type { PublicCacheTag } from './public-cache.constants';

/**
 * Header carrying the shared secret that authenticates this service to the
 * storefront's revalidation endpoint.
 *
 * Spelled once here and once in `frontend/src/app/api/revalidate/route.ts` — the
 * two ends of one contract, each with its own literal. It is not a bearer token
 * and it is never sent to a browser: the only holder is this process.
 */
export const REVALIDATE_SECRET_HEADER = 'X-Revalidate-Secret';

/** A hung request must not sit on the event loop. The endpoint answers in milliseconds. */
const REQUEST_TIMEOUT_MS = 5_000;

/**
 * Tells the storefront that something it cached is now stale.
 *
 * ## Why this is a server-to-server call
 *
 * The cache being expired lives in the Next.js application (in production: on
 * Vercel), and it is keyed by tag. This API writes rows and has no handle on that
 * cache, so the two are joined by one authenticated HTTP request made *from here*
 * after a write commits — never by asking the browser to do it. Routing it through
 * the browser would fail in exactly the deployment this is built for: the session
 * cookie is scoped to the API's origin, so a request from the page to the
 * storefront's own origin carries no credential and the endpoint must refuse it.
 *
 * ## Why a failure here is only a freshness problem
 *
 * The database write has already committed by the time this runs, and it is not
 * part of any transaction with it. So a failure is logged and dropped: the
 * storefront stays *correct*, merely serving its previous copy until its normal
 * revalidation window expires. It must never fail the admin's request or suggest
 * the save did not happen — it did.
 */
@Injectable()
export class PublicCacheService {
  private readonly logger = new Logger(PublicCacheService.name);
  private readonly endpoint?: string;
  private readonly secret?: string;

  constructor(config: ConfigService) {
    this.endpoint = config.get<string>('revalidation.url');
    this.secret = config.get<string>('revalidation.secret');

    if (!this.endpoint || !this.secret) {
      // Development convenience, not a production state: `env.validation.ts`
      // requires both when NODE_ENV is production.
      this.logger.warn(
        'Public cache revalidation is not configured (REVALIDATE_URL / REVALIDATE_SECRET). ' +
          'Admin edits will still save; the storefront will pick them up when its own ' +
          'revalidation window expires.',
      );
    }
  }

  /**
   * Fire-and-forget. Deliberately returns `void`: the caller is the response path
   * of a request that has already succeeded, and nothing about a cache purge may
   * delay it or fail it.
   */
  revalidate(tags: readonly PublicCacheTag[], adminPath: string): void {
    if (tags.length === 0 || !this.endpoint || !this.secret) {
      return;
    }

    void this.notify([...tags], adminPath);
  }

  private async notify(tags: PublicCacheTag[], adminPath: string): Promise<void> {
    try {
      const response = await fetch(this.endpoint as string, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          [REVALIDATE_SECRET_HEADER]: this.secret as string,
        },
        body: JSON.stringify({ tags }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        this.logger.warn(
          `Storefront revalidation after ${adminPath} was refused (HTTP ${response.status}). ` +
            'The change is saved; the storefront will refresh when its window expires.',
        );
        return;
      }

      this.logger.log(`Storefront cache invalidated after ${adminPath}: ${tags.join(', ')}`);
    } catch (error) {
      // Unreachable storefront, DNS failure, timeout. Never re-thrown: see the
      // class comment.
      this.logger.warn(
        `Could not reach the storefront to revalidate after ${adminPath}: ` +
          `${(error as Error).message}. The change is saved; the storefront will refresh ` +
          'when its window expires.',
      );
    }
  }
}
