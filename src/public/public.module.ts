import { Module } from '@nestjs/common';

import { SettingsModule } from '../settings/settings.module';
import { PublicCategoriesController } from './controllers/public-categories.controller';
import { PublicProductsController } from './controllers/public-products.controller';
import { PublicSettingsController } from './controllers/public-settings.controller';
import { PublicCategoriesService } from './services/public-categories.service';
import { PublicProductsService } from './services/public-products.service';

/**
 * The storefront API.
 *
 * ## Why this is its own module rather than "admin endpoints with a flag"
 *
 * The separation is structural, not conditional. The services here have their own
 * `select` statements that name only publishable fields, so there is no branch that
 * could be flipped the wrong way and no admin mapper that could be reached from a
 * public route. `PublicProductsService` cannot return a cost price because
 * `costPrice` is not part of any query it runs.
 *
 * `SettingsModule` is the one shared dependency, and only its
 * `getPublicSettings()` method is called — that method reads an allow-list of keys,
 * so internal settings are not loaded at all.
 *
 * Every route is marked `@Public()`, the single opt-out from the global guard.
 * Grepping for `@Public()` therefore enumerates the entire unauthenticated attack
 * surface of this API.
 */
@Module({
  imports: [SettingsModule],
  controllers: [PublicProductsController, PublicCategoriesController, PublicSettingsController],
  providers: [PublicProductsService, PublicCategoriesService],
})
export class PublicModule {}
