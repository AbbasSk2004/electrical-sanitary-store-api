import { Module } from '@nestjs/common';

import { CategoriesController } from './categories.controller';
import { CategoriesService } from './categories.service';

/**
 * The public module deliberately does **not** import this one: the admin
 * category responses include fields (product counts, inactive rows) that must
 * never reach the storefront. The public side has its own narrow queries.
 */
@Module({
  controllers: [CategoriesController],
  providers: [CategoriesService],
})
export class CategoriesModule {}
