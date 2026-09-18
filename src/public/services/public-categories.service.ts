import { Injectable, NotFoundException } from '@nestjs/common';

import { PrismaService } from '../../prisma/prisma.service';
import { PublicCategoryDetail, PublicCategorySummary } from '../dto/public-response.dto';

/**
 * Public category reads.
 *
 * Separate from `CategoriesService` for the same reason the product reads are
 * separate: the admin response carries `productCount` over *all* products and
 * inactive rows, and nothing from that shape should ever reach the storefront by
 * accident. Only active categories are visible, and the count is limited to active
 * products so the number on a category tile matches what the customer will find
 * inside it.
 */
@Injectable()
export class PublicCategoriesService {
  constructor(private readonly prisma: PrismaService) {}

  async findAll(): Promise<PublicCategorySummary[]> {
    const categories = await this.prisma.category.findMany({
      where: { isActive: true },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        imageUrl: true,
        _count: {
          select: {
            products: { where: { isActive: true } },
          },
        },
      },
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
    });

    return categories.map((category) => ({
      id: category.id,
      name: category.name,
      slug: category.slug,
      description: category.description,
      imageUrl: category.imageUrl,
      productCount: category._count.products,
    }));
  }

  async findBySlug(slug: string): Promise<PublicCategoryDetail> {
    const category = await this.prisma.category.findFirst({
      where: { slug, isActive: true },
      select: {
        id: true,
        name: true,
        slug: true,
        description: true,
        imageUrl: true,
        _count: { select: { products: { where: { isActive: true } } } },
      },
    });

    if (!category) {
      throw new NotFoundException('التصنيف غير موجود');
    }

    return {
      id: category.id,
      name: category.name,
      slug: category.slug,
      description: category.description,
      imageUrl: category.imageUrl,
      productCount: category._count.products,
    };
  }
}
