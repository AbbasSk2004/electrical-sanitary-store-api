import { Controller, Get, Param, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../common/decorators/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { PaginatedResult } from '../../common/dto/pagination.dto';
import { PublicProductQueryDto } from '../dto/public-query.dto';
import {
  PublicProductDetail,
  PublicProductListItem,
  PublicProductSitemapEntry,
} from '../dto/public-response.dto';
import { PublicProductsService } from '../services/public-products.service';

/**
 * Public product catalogue — **no authentication, no private data**.
 *
 * Every handler is marked `@Public()`, which is the single, reviewable opt-out
 * from the global admin guard. The service behind it selects only fields that are
 * safe to publish, so cost prices, stock levels, suppliers and financial figures
 * cannot appear in a response even by accident.
 */
@ApiTags('Public · Products')
@Controller('public/products')
export class PublicProductsController {
  constructor(private readonly products: PublicProductsService) {}

  @Get()
  @Public()
  @ResponseMessage('Products loaded')
  @ApiOperation({ summary: 'Browse active products with search, category filter and sorting' })
  findAll(@Query() query: PublicProductQueryDto): Promise<PaginatedResult<PublicProductListItem>> {
    return this.products.findAll(query);
  }

  // Declared before `:slug` so "sitemap" is not treated as a product slug.
  @Get('sitemap')
  @Public()
  @ResponseMessage('Sitemap entries loaded')
  @ApiOperation({ summary: 'Product slugs and last-modified dates for sitemap.xml' })
  findSitemapEntries(): Promise<PublicProductSitemapEntry[]> {
    return this.products.findSitemapEntries();
  }

  @Get(':slug')
  @Public()
  @ResponseMessage('Product loaded')
  @ApiOperation({ summary: 'Product detail by SEO-friendly slug' })
  findBySlug(@Param('slug') slug: string): Promise<PublicProductDetail> {
    return this.products.findBySlug(slug);
  }
}
