import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  buildPaginatedResult,
  PaginatedResult,
  paginationSkip,
} from '../common/dto/pagination.dto';
import { generateUniqueSlug } from '../common/utils/slug.util';
import { PrismaService } from '../prisma/prisma.service';
import { CreateCategoryDto } from './dto/create-category.dto';
import { ListCategoriesQueryDto } from './dto/list-categories-query.dto';
import { UpdateCategoryDto } from './dto/update-category.dto';

const CATEGORY_SELECT = {
  id: true,
  name: true,
  slug: true,
  description: true,
  imageUrl: true,
  sortOrder: true,
  isActive: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.CategorySelect;

export interface CategoryResponse {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  imageUrl: string | null;
  sortOrder: number;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** Number of products in this category — lets the UI warn before deactivating. */
  productCount: number;
}

/**
 * Category management.
 *
 * A category is a simple grouping label, so this service stays small: slug
 * allocation, list/detail reads, and a delete rule that protects history.
 */
@Injectable()
export class CategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async create(dto: CreateCategoryDto): Promise<CategoryResponse> {
    const slug = await generateUniqueSlug(dto.name, (candidate) => this.slugExists(candidate));

    const category = await this.prisma.category.create({
      data: {
        name: dto.name,
        slug,
        description: dto.description ?? null,
        imageUrl: dto.imageUrl ?? null,
        sortOrder: dto.sortOrder ?? 0,
        isActive: dto.isActive ?? true,
      },
      select: { ...CATEGORY_SELECT, _count: { select: { products: true } } },
    });

    return this.toResponse(category);
  }

  async findAll(query: ListCategoriesQueryDto): Promise<PaginatedResult<CategoryResponse>> {
    const where: Prisma.CategoryWhereInput = {
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.search
        ? {
            OR: [{ name: { contains: query.search } }, { slug: { contains: query.search } }],
          }
        : {}),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.category.findMany({
        where,
        select: { ...CATEGORY_SELECT, _count: { select: { products: true } } },
        orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.category.count({ where }),
    ]);

    return buildPaginatedResult(
      rows.map((row) => this.toResponse(row)),
      total,
      query,
    );
  }

  /**
   * Compact list for `<select>` inputs in the admin UI.
   *
   * Bounded on purpose: a dropdown cannot render thousands of rows anyway, and an
   * unbounded "give me everything" endpoint is how a simple admin screen starts
   * timing out years later. 500 is far beyond any realistic category count.
   */
  async findOptions(): Promise<Array<{ id: string; name: string; isActive: boolean }>> {
    return this.prisma.category.findMany({
      select: { id: true, name: true, isActive: true },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      take: 500,
    });
  }

  async findOne(id: string): Promise<CategoryResponse> {
    const category = await this.prisma.category.findUnique({
      where: { id },
      select: { ...CATEGORY_SELECT, _count: { select: { products: true } } },
    });

    if (!category) {
      throw new NotFoundException('التصنيف غير موجود');
    }

    return this.toResponse(category);
  }

  async update(id: string, dto: UpdateCategoryDto): Promise<CategoryResponse> {
    const existing = await this.prisma.category.findUnique({
      where: { id },
      select: { id: true, name: true },
    });

    if (!existing) {
      throw new NotFoundException('التصنيف غير موجود');
    }

    // The slug follows the name, unless the name did not actually change.
    // Renaming keeps old URLs working only as long as the slug is stable, so we
    // only re-slug when the name genuinely differs.
    let slug: string | undefined;
    if (dto.name !== undefined && dto.name !== existing.name) {
      slug = await generateUniqueSlug(dto.name, (candidate) => this.slugExists(candidate, id));
    }

    const category = await this.prisma.category.update({
      where: { id },
      data: {
        ...(dto.name === undefined ? {} : { name: dto.name }),
        ...(slug === undefined ? {} : { slug }),
        ...(dto.description === undefined ? {} : { description: dto.description || null }),
        ...(dto.imageUrl === undefined ? {} : { imageUrl: dto.imageUrl || null }),
        ...(dto.sortOrder === undefined ? {} : { sortOrder: dto.sortOrder }),
        ...(dto.isActive === undefined ? {} : { isActive: dto.isActive }),
      },
      select: { ...CATEGORY_SELECT, _count: { select: { products: true } } },
    });

    return this.toResponse(category);
  }

  /**
   * Hard-delete a category — but only while it is empty.
   *
   * If products still point at it, deleting would either orphan them or require
   * rewriting their history, so the request is refused with a clear instruction
   * to deactivate instead. `onDelete: Restrict` on the relation is the database
   * level backstop for the same rule.
   */
  async remove(id: string): Promise<{ deleted: true; id: string }> {
    const category = await this.prisma.category.findUnique({
      where: { id },
      select: { id: true, name: true, _count: { select: { products: true } } },
    });

    if (!category) {
      throw new NotFoundException('التصنيف غير موجود');
    }

    if (category._count.products > 0) {
      throw new ConflictException(
        `«${category.name}» لا يزال يحتوي على ${category._count.products} منتج. ` +
          'انقلها أو عطّلها أولاً، أو عطّل هذا التصنيف بدلاً من حذفه.',
      );
    }

    await this.prisma.category.delete({ where: { id } });

    return { deleted: true, id };
  }

  private async slugExists(slug: string, excludeId?: string): Promise<boolean> {
    const match = await this.prisma.category.findUnique({ where: { slug }, select: { id: true } });
    return match !== null && match.id !== excludeId;
  }

  private toResponse(category: {
    id: string;
    name: string;
    slug: string;
    description: string | null;
    imageUrl: string | null;
    sortOrder: number;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
    _count: { products: number };
  }): CategoryResponse {
    return {
      id: category.id,
      name: category.name,
      slug: category.slug,
      description: category.description,
      imageUrl: category.imageUrl,
      sortOrder: category.sortOrder,
      isActive: category.isActive,
      createdAt: category.createdAt,
      updatedAt: category.updatedAt,
      productCount: category._count.products,
    };
  }
}
