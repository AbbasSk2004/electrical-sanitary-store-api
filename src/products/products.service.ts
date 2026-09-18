import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, StockMovementType } from '@prisma/client';

import { STOCK_REFERENCE_TYPES } from '../common/constants/stock.constants';
import {
  buildPaginatedResult,
  PaginatedResult,
  paginationSkip,
} from '../common/dto/pagination.dto';
import { generateUniqueSlug } from '../common/utils/slug.util';
import { deriveStockStatus } from '../common/utils/stock-status.util';
import { PrismaService } from '../prisma/prisma.service';
import { StockLedgerService } from '../inventory/stock-ledger.service';
import { ImageStorageService } from '../uploads/image-storage.service';
import {
  AddProductImageDto,
  CreateProductDto,
  ReorderProductImagesDto,
  ReplaceProductImageDto,
  UpdateProductDto,
  UpdateProductImageDto,
} from './dto/product.dto';
import { ListProductsQueryDto, ProductOptionsQueryDto } from './dto/list-products-query.dto';
import {
  ProductDetail,
  ProductImageItem,
  ProductListItem,
  ProductOption,
} from './dto/product-response.dto';

/**
 * The product fields every admin list/detail read starts from.
 *
 * A single `satisfies Prisma.ProductSelect` constant means an accidental
 * `include` cannot leak a field into a response by default, and TypeScript
 * checks the mapper below against exactly this shape.
 */
const PRODUCT_LIST_SELECT = {
  id: true,
  name: true,
  slug: true,
  sku: true,
  brand: true,
  unit: true,
  isActive: true,
  costPrice: true,
  sellingPrice: true,
  stockQuantity: true,
  minimumStock: true,
  createdAt: true,
  updatedAt: true,
  category: { select: { id: true, name: true } },
  images: {
    select: { imageUrl: true },
    orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
    take: 1,
  },
  _count: {
    select: {
      purchaseItems: true,
      saleItems: true,
      purchaseReturnItems: true,
      saleReturnItems: true,
    },
  },
} satisfies Prisma.ProductSelect;

const PRODUCT_DETAIL_SELECT = {
  ...PRODUCT_LIST_SELECT,
  description: true,
  images: {
    select: { id: true, imageUrl: true, publicId: true, sortOrder: true, isPrimary: true },
    orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
  },
} satisfies Prisma.ProductSelect;

/**
 * Product catalogue management.
 *
 * Two rules shape everything here:
 *
 *   1. **Stock is not a product field.** Creating a product with opening stock
 *      goes through `StockLedgerService` inside the same transaction, so the
 *      ledger and the cached quantity can never disagree. Editing a product never
 *      touches stock — that is what adjustments, purchases and sales are for.
 *
 *   2. **History is not editable.** A product that appears on a purchase, sale or
 *      return cannot be deleted, only deactivated. Historical documents must keep
 *      pointing at a row that exists.
 */
@Injectable()
export class ProductsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stockLedger: StockLedgerService,
    private readonly imageStorage: ImageStorageService,
  ) {}

  /**
   * Create a product, optionally with the stock already on the shelf.
   *
   * Transactional because "create the product" and "record where its opening
   * quantity came from" are one event: a product saved without its opening-stock
   * movement would report a quantity with no explanation in the ledger.
   */
  async create(dto: CreateProductDto): Promise<ProductDetail> {
    const category = await this.prisma.category.findUnique({
      where: { id: dto.categoryId },
      select: { id: true, isActive: true },
    });

    if (!category) {
      throw new BadRequestException('التصنيف المحدَّد غير موجود');
    }

    if (dto.sku) {
      await this.assertSkuIsFree(dto.sku);
    }

    const openingQuantity = dto.openingStockQuantity ?? 0;

    const productId = await this.prisma.$transaction(async (tx) => {
      const slug = await generateUniqueSlug(
        dto.name,
        async (candidate) => (await tx.product.count({ where: { slug: candidate } })) > 0,
        'product',
      );

      const product = await tx.product.create({
        data: {
          name: dto.name,
          slug,
          // `dto.sku` is already `undefined` for a blank value (see the DTO), so this
          // is a belt-and-braces guard against storing an empty unique code — two
          // products with `sku = ''` would collide on the unique index.
          sku: dto.sku && dto.sku.length > 0 ? dto.sku : null,
          categoryId: dto.categoryId,
          brand: dto.brand ?? null,
          description: dto.description ?? null,
          unit: dto.unit && dto.unit.length > 0 ? dto.unit : 'قطعة',
          costPrice: dto.costPrice,
          sellingPrice: dto.sellingPrice,
          minimumStock: dto.minimumStock ?? 0,
          isActive: dto.isActive ?? true,
          stockQuantity: 0,
        },
        select: { id: true },
      });

      if (openingQuantity > 0) {
        await this.stockLedger.increaseStock(tx, {
          productId: product.id,
          type: StockMovementType.OPENING_STOCK,
          quantity: openingQuantity,
          referenceType: STOCK_REFERENCE_TYPES.product,
          referenceId: product.id,
          reason: 'مخزون افتتاحي مسجّل عند إنشاء المنتج',
        });
      }

      return product.id;
    });

    return this.findOne(productId);
  }

  async findAll(query: ListProductsQueryDto): Promise<PaginatedResult<ProductListItem>> {
    const where = this.buildListFilter(query);

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        select: PRODUCT_LIST_SELECT,
        orderBy: this.buildOrderBy(query),
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);

    return buildPaginatedResult(
      rows.map((row) => this.toListItem(row)),
      total,
      query,
    );
  }

  /**
   * Compact list for the line pickers in the sale and purchase forms.
   *
   * Bounded to 25 rows: a picker is a search box, not a catalogue browser, and a
   * list that grows without limit is how a fast form becomes a slow one. The
   * caller passes `search` to narrow it.
   */
  async findOptions(query: ProductOptionsQueryDto): Promise<ProductOption[]> {
    const where: Prisma.ProductWhereInput = {
      ...(query.includeInactive ? {} : { isActive: true }),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search } },
              { sku: { contains: query.search } },
              { brand: { contains: query.search } },
            ],
          }
        : {}),
    };

    const rows = await this.prisma.product.findMany({
      where,
      select: {
        id: true,
        name: true,
        sku: true,
        unit: true,
        costPrice: true,
        sellingPrice: true,
        stockQuantity: true,
        isActive: true,
      },
      orderBy: { name: 'asc' },
      take: 25,
    });

    return rows.map((row) => ({
      ...row,
      costPrice: row.costPrice.toString(),
      sellingPrice: row.sellingPrice.toString(),
    }));
  }

  async findOne(id: string): Promise<ProductDetail> {
    const product = await this.prisma.product.findUnique({
      where: { id },
      select: PRODUCT_DETAIL_SELECT,
    });

    if (!product) {
      throw new NotFoundException('المنتج غير موجود');
    }

    return {
      ...this.toListItem(product),
      description: product.description,
      images: product.images,
    };
  }

  async update(id: string, dto: UpdateProductDto): Promise<ProductDetail> {
    const existing = await this.prisma.product.findUnique({
      where: { id },
      select: { id: true, name: true, sku: true },
    });

    if (!existing) {
      throw new NotFoundException('المنتج غير موجود');
    }

    if (dto.categoryId) {
      const category = await this.prisma.category.findUnique({
        where: { id: dto.categoryId },
        select: { id: true },
      });
      if (!category) {
        throw new BadRequestException('التصنيف المحدَّد غير موجود');
      }
    }

    if (dto.sku && dto.sku !== existing.sku) {
      await this.assertSkuIsFree(dto.sku, id);
    }

    // The slug follows the name only when the name actually changed, so a public
    // URL never moves for an unrelated edit.
    const slug =
      dto.name !== undefined && dto.name !== existing.name
        ? await generateUniqueSlug(
            dto.name,
            async (candidate) =>
              (await this.prisma.product.count({ where: { slug: candidate, id: { not: id } } })) >
              0,
            'product',
          )
        : undefined;

    await this.prisma.product.update({
      where: { id },
      data: {
        ...(dto.name === undefined ? {} : { name: dto.name }),
        ...(slug === undefined ? {} : { slug }),
        ...(dto.sku === undefined ? {} : { sku: dto.sku.length > 0 ? dto.sku : null }),
        ...(dto.categoryId === undefined ? {} : { categoryId: dto.categoryId }),
        ...(dto.brand === undefined ? {} : { brand: dto.brand || null }),
        ...(dto.description === undefined ? {} : { description: dto.description || null }),
        ...(dto.unit === undefined ? {} : { unit: dto.unit || 'قطعة' }),
        // Never touches `stockQuantity` — see the class comment.
        ...(dto.costPrice === undefined ? {} : { costPrice: dto.costPrice }),
        ...(dto.sellingPrice === undefined ? {} : { sellingPrice: dto.sellingPrice }),
        ...(dto.minimumStock === undefined ? {} : { minimumStock: dto.minimumStock }),
        ...(dto.isActive === undefined ? {} : { isActive: dto.isActive }),
      },
    });

    return this.findOne(id);
  }

  /**
   * Hard-delete a product that has no purchase, sale or return history.
   *
   * Anything else is refused with an explicit instruction. Deleting a product
   * that a past sale points at would either fail at the foreign key or — far
   * worse — silently corrupt the profit report, so the rule is enforced here and
   * `onDelete: Restrict` on the relations is the database-level backstop.
   *
   * Stock movements belonging to the product are removed with it: they describe
   * nothing except this product's existence.
   */
  async remove(id: string): Promise<{ deleted: true; id: string }> {
    const product = await this.prisma.product.findUnique({
      where: { id },
      select: {
        id: true,
        name: true,
        _count: {
          select: {
            purchaseItems: true,
            saleItems: true,
            purchaseReturnItems: true,
            saleReturnItems: true,
          },
        },
      },
    });

    if (!product) {
      throw new NotFoundException('المنتج غير موجود');
    }

    const references =
      product._count.purchaseItems +
      product._count.saleItems +
      product._count.purchaseReturnItems +
      product._count.saleReturnItems;

    if (references > 0) {
      throw new ConflictException(
        `«${product.name}» جزء من ${references} عملية شراء أو بيع أو مرتجع ولا يمكن حذفه ` +
          'دون الإضرار بذلك السجل. عطّله بدلاً من ذلك — سيختفي من واجهة المتجر ويبقى في تقاريرك.',
      );
    }

    const images = await this.prisma.productImage.findMany({
      where: { productId: id },
      select: { publicId: true },
    });

    await this.prisma.$transaction([
      this.prisma.stockMovement.deleteMany({ where: { productId: id } }),
      this.prisma.productImage.deleteMany({ where: { productId: id } }),
      this.prisma.product.delete({ where: { id } }),
    ]);

    // Provider cleanup happens after the database is consistent: a failure here
    // leaves an orphaned asset, not a half-deleted product.
    await Promise.all(images.map((image) => this.imageStorage.delete(image.publicId)));

    return { deleted: true, id };
  }

  // ── Images ────────────────────────────────────────────────────────────────

  async addImage(productId: string, dto: AddProductImageDto): Promise<ProductImageItem> {
    await this.assertProductExists(productId);

    return this.prisma.$transaction(async (tx) => {
      const count = await tx.productImage.count({ where: { productId } });
      const makePrimary = dto.isPrimary ?? count === 0;

      if (makePrimary) {
        await tx.productImage.updateMany({
          where: { productId },
          data: { isPrimary: false },
        });
      }

      return tx.productImage.create({
        data: {
          productId,
          imageUrl: dto.imageUrl,
          publicId: dto.publicId ?? null,
          sortOrder: count,
          isPrimary: makePrimary,
        },
        select: { id: true, imageUrl: true, publicId: true, sortOrder: true, isPrimary: true },
      });
    });
  }

  /** Reorder every image in one call — a drag-and-drop reorder is a whole-list edit. */
  async reorderImages(
    productId: string,
    dto: ReorderProductImagesDto,
  ): Promise<ProductImageItem[]> {
    await this.assertProductExists(productId);

    const images = await this.prisma.productImage.findMany({
      where: { productId },
      select: { id: true },
    });

    const known = new Set(images.map((image) => image.id));
    const unknown = dto.imageIds.filter((imageId) => !known.has(imageId));

    if (unknown.length > 0) {
      throw new BadRequestException('صورة واحدة أو أكثر لا تنتمي إلى هذا المنتج');
    }

    await this.prisma.$transaction(
      dto.imageIds.map((imageId, index) =>
        this.prisma.productImage.update({
          where: { id: imageId },
          data: { sortOrder: index },
        }),
      ),
    );

    return this.listImages(productId);
  }

  async updateImage(
    productId: string,
    imageId: string,
    dto: UpdateProductImageDto,
  ): Promise<ProductImageItem> {
    await this.assertImageBelongsToProduct(productId, imageId);

    return this.prisma.$transaction(async (tx) => {
      if (dto.isPrimary === true) {
        await tx.productImage.updateMany({ where: { productId }, data: { isPrimary: false } });
      }

      return tx.productImage.update({
        where: { id: imageId },
        data: {
          ...(dto.sortOrder === undefined ? {} : { sortOrder: dto.sortOrder }),
          ...(dto.isPrimary === undefined ? {} : { isPrimary: dto.isPrimary }),
        },
        select: { id: true, imageUrl: true, publicId: true, sortOrder: true, isPrimary: true },
      });
    });
  }

  /**
   * Swap the file behind an existing image, keeping the image's slot.
   *
   * The database is repointed first and the superseded asset is deleted
   * afterwards. That order is deliberate: a failed provider delete leaves one
   * orphan in Cloudinary (which the service logs), whereas deleting first would
   * leave the product showing an image that no longer exists.
   */
  async replaceImage(
    productId: string,
    imageId: string,
    dto: ReplaceProductImageDto,
  ): Promise<ProductImageItem> {
    const existing = await this.assertImageBelongsToProduct(productId, imageId);

    const updated = await this.prisma.productImage.update({
      where: { id: imageId },
      data: {
        imageUrl: dto.imageUrl,
        publicId: dto.publicId && dto.publicId.length > 0 ? dto.publicId : null,
      },
      select: { id: true, imageUrl: true, publicId: true, sortOrder: true, isPrimary: true },
    });

    if (existing.publicId && existing.publicId !== updated.publicId) {
      await this.imageStorage.delete(existing.publicId);
    }

    return updated;
  }

  async removeImage(productId: string, imageId: string): Promise<{ deleted: true; id: string }> {
    const image = await this.assertImageBelongsToProduct(productId, imageId);

    await this.prisma.productImage.delete({ where: { id: imageId } });

    // If the primary image went away, promote the next one so the storefront
    // never shows a product card with no picture while others exist.
    if (image.isPrimary) {
      const next = await this.prisma.productImage.findFirst({
        where: { productId },
        orderBy: { sortOrder: 'asc' },
        select: { id: true },
      });

      if (next) {
        await this.prisma.productImage.update({
          where: { id: next.id },
          data: { isPrimary: true },
        });
      }
    }

    await this.imageStorage.delete(image.publicId);

    return { deleted: true, id: imageId };
  }

  private async listImages(productId: string): Promise<ProductImageItem[]> {
    return this.prisma.productImage.findMany({
      where: { productId },
      select: { id: true, imageUrl: true, publicId: true, sortOrder: true, isPrimary: true },
      orderBy: [{ isPrimary: 'desc' }, { sortOrder: 'asc' }],
    });
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private buildListFilter(query: ListProductsQueryDto): Prisma.ProductWhereInput {
    return {
      ...(query.isActive === undefined ? {} : { isActive: query.isActive }),
      ...(query.categoryId ? { categoryId: query.categoryId } : {}),
      ...(query.search
        ? {
            OR: [
              { name: { contains: query.search } },
              { sku: { contains: query.search } },
              { brand: { contains: query.search } },
            ],
          }
        : {}),
      ...this.stockStatusFilter(query.stockStatus),
    };
  }

  private buildOrderBy(
    query: ListProductsQueryDto,
  ): Prisma.ProductOrderByWithRelationInput | Prisma.ProductOrderByWithRelationInput[] {
    const direction = query.sortOrder ?? 'asc';

    switch (query.sortBy) {
      case 'stockQuantity':
        return [{ stockQuantity: direction }, { name: 'asc' }];
      case 'sellingPrice':
        return [{ sellingPrice: direction }, { name: 'asc' }];
      case 'costPrice':
        return [{ costPrice: direction }, { name: 'asc' }];
      case 'createdAt':
        return [{ createdAt: query.sortOrder ?? 'desc' }, { name: 'asc' }];
      case 'name':
        return [{ name: direction }];
      default:
        // Newest first: what the owner just added is what they look for next.
        return [{ createdAt: 'desc' }, { name: 'asc' }];
    }
  }

  /** Mirrors the inventory module's filter — same rules, same field reference. */
  private stockStatusFilter(status?: string): Prisma.ProductWhereInput {
    if (status === 'out_of_stock') {
      return { stockQuantity: { lte: 0 } };
    }
    if (status === 'low_stock') {
      return { stockQuantity: { gt: 0, lte: this.prisma.product.fields.minimumStock } };
    }
    if (status === 'in_stock') {
      return { stockQuantity: { gt: this.prisma.product.fields.minimumStock } };
    }
    return {};
  }

  private async assertProductExists(productId: string): Promise<void> {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: { id: true },
    });

    if (!product) {
      throw new NotFoundException('المنتج غير موجود');
    }
  }

  private async assertImageBelongsToProduct(
    productId: string,
    imageId: string,
  ): Promise<{ id: string; publicId: string | null; isPrimary: boolean }> {
    const image = await this.prisma.productImage.findFirst({
      where: { id: imageId, productId },
      select: { id: true, publicId: true, isPrimary: true },
    });

    if (!image) {
      throw new NotFoundException('الصورة غير موجودة لهذا المنتج');
    }

    return image;
  }

  private async assertSkuIsFree(sku: string, excludeId?: string): Promise<void> {
    const match = await this.prisma.product.findUnique({
      where: { sku },
      select: { id: true },
    });

    if (match && match.id !== excludeId) {
      throw new ConflictException(`رمز المنتج «${sku}» مستخدم بالفعل في منتج آخر`);
    }
  }

  private toListItem(product: {
    id: string;
    name: string;
    slug: string;
    sku: string | null;
    brand: string | null;
    unit: string;
    isActive: boolean;
    costPrice: Prisma.Decimal;
    sellingPrice: Prisma.Decimal;
    stockQuantity: number;
    minimumStock: number;
    createdAt: Date;
    updatedAt: Date;
    category: { id: string; name: string } | null;
    images: Array<{ imageUrl: string }>;
    _count: {
      purchaseItems: number;
      saleItems: number;
      purchaseReturnItems: number;
      saleReturnItems: number;
    };
  }): ProductListItem {
    const { _count } = product;

    return {
      id: product.id,
      name: product.name,
      slug: product.slug,
      sku: product.sku,
      brand: product.brand,
      unit: product.unit,
      isActive: product.isActive,
      category: product.category,
      costPrice: product.costPrice.toString(),
      sellingPrice: product.sellingPrice.toString(),
      stockQuantity: product.stockQuantity,
      minimumStock: product.minimumStock,
      stockStatus: deriveStockStatus(product.stockQuantity, product.minimumStock),
      primaryImageUrl: product.images[0]?.imageUrl ?? null,
      hasTransactions:
        _count.purchaseItems +
          _count.saleItems +
          _count.purchaseReturnItems +
          _count.saleReturnItems >
        0,
      createdAt: product.createdAt,
      updatedAt: product.updatedAt,
    };
  }
}
