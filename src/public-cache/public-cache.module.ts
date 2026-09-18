import { Module } from '@nestjs/common';

import { PublicCacheInterceptor } from './public-cache.interceptor';
import { PublicCacheService } from './public-cache.service';

/**
 * Public storefront cache invalidation.
 *
 * There is no controller here. This module exists to *make the call*, not to
 * receive one: the API tells the Next.js application when the public cache it owns
 * has gone stale. The service is exported so a future caller that mutates outside
 * a normal request path (a scheduled job, for instance) can reuse the exact same
 * mechanism rather than growing a second one.
 */
@Module({
  providers: [PublicCacheService, PublicCacheInterceptor],
  exports: [PublicCacheService],
})
export class PublicCacheModule {}
