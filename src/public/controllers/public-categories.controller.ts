import { Controller, Get, Param } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../common/decorators/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { PublicCategoryDetail, PublicCategorySummary } from '../dto/public-response.dto';
import { PublicCategoriesService } from '../services/public-categories.service';

@ApiTags('Public · Categories')
@Controller('public/categories')
export class PublicCategoriesController {
  constructor(private readonly categories: PublicCategoriesService) {}

  @Get()
  @Public()
  @ResponseMessage('Categories loaded')
  @ApiOperation({ summary: 'List active categories with their active product counts' })
  findAll(): Promise<PublicCategorySummary[]> {
    return this.categories.findAll();
  }

  @Get(':slug')
  @Public()
  @ResponseMessage('Category loaded')
  @ApiOperation({ summary: 'Category detail by SEO-friendly slug' })
  findBySlug(@Param('slug') slug: string): Promise<PublicCategoryDetail> {
    return this.categories.findBySlug(slug);
  }
}
