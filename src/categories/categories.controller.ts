import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { PaginatedResult } from '../common/dto/pagination.dto';
import { CategoriesService, CategoryResponse } from './categories.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { ListCategoriesQueryDto } from './dto/list-categories-query.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';

/**
 * Categories (admin).
 *
 * Controllers in this codebase stay thin on purpose: parse and validate the
 * request, call one service method, return its result. All rules — slug
 * allocation, the delete guard — live in `CategoriesService`.
 *
 * `@Param('id', ParseUUIDPipe)` rejects a malformed id with 400 rather than
 * letting it reach the database as a lookup that can only fail.
 */
@ApiTags('Admin · Categories')
@Controller('admin/categories')
export class CategoriesController {
  constructor(private readonly categories: CategoriesService) {}

  @Get()
  @ResponseMessage('Categories loaded')
  @ApiOperation({ summary: 'List categories with search, filter and pagination' })
  findAll(@Query() query: ListCategoriesQueryDto): Promise<PaginatedResult<CategoryResponse>> {
    return this.categories.findAll(query);
  }

  // Declared before `:id` so that "options" is not parsed as a category id.
  @Get('options')
  @ResponseMessage('Category options loaded')
  @ApiOperation({ summary: 'Compact category list for select inputs' })
  findOptions(): Promise<Array<{ id: string; name: string; isActive: boolean }>> {
    return this.categories.findOptions();
  }

  @Get(':id')
  @ResponseMessage('Category loaded')
  @ApiOperation({ summary: 'Read one category' })
  findOne(@Param('id', ParseUUIDPipe) id: string): Promise<CategoryResponse> {
    return this.categories.findOne(id);
  }

  @Post()
  @ResponseMessage('Category created successfully')
  @ApiOperation({ summary: 'Create a category' })
  create(@Body() dto: CreateCategoryDto): Promise<CategoryResponse> {
    return this.categories.create(dto);
  }

  @Patch(':id')
  @ResponseMessage('Category updated successfully')
  @ApiOperation({ summary: 'Update a category' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCategoryDto,
  ): Promise<CategoryResponse> {
    return this.categories.update(id, dto);
  }

  @Delete(':id')
  @ResponseMessage('Category deleted successfully')
  @ApiOperation({ summary: 'Delete a category that has no products' })
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<{ deleted: true; id: string }> {
    return this.categories.remove(id);
  }
}
