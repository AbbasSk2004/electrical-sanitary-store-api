import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, StockMovementType } from '@prisma/client';

import { STOCK_REFERENCE_TYPES } from '../common/constants/stock.constants';
import {
  buildPaginatedResult,
  PaginatedResult,
  paginationSkip,
} from '../common/dto/pagination.dto';
import { money } from '../common/utils/money.util';
import { deriveStockStatus } from '../common/utils/stock-status.util';
import { PrismaService } from '../prisma/prisma.service';
import { CreateAdjustmentDto } from './dto/create-adjustment.dto';
import {
  AdjustmentResult,
  InventorySummary,
  LowStockItem,
  StockMovementItem,
  StockOverviewItem,
} from './dto/inventory-response.dto';
import { ListMovementsQueryDto } from './dto/list-movements-query.dto';
import { ListStockQueryDto } from './dto/list-stock-query.dto';
import { StockLedgerService } from './stock-ledger.service';

const STOCK_PRODUCT_SELECT = {
  id: true,
  name: true,
  sku: true,
  brand: true,
  unit: true,
  stockQuantity: true,
  minimumStock: true,
  costPrice: true,
  sellingPrice: true,
  isActive: true,
  category: { select: { id: true, name: true } },
} satisfies Prisma.ProductSelect;

/**
 * Inventory reads and manual stock corrections.
 *
 * Writes to stock happen through `StockLedgerService` — this service never
 * touches `stockQuantity` directly, it only asks the ledger to.
 */
@Injectable()
export class InventoryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stockLedger: StockLedgerService,
  ) {}

  /** Current stock levels, with the derived status the UI badges depend on. */
  async getStockOverview(query: ListStockQueryDto): Promise<PaginatedResult<StockOverviewItem>> {
    const where: Prisma.ProductWhereInput = {
      ...(query.includeInactive ? {} : { isActive: true }),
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

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.product.findMany({
        where,
        select: STOCK_PRODUCT_SELECT,
        // Lowest stock first: the rows that need attention are at the top.
        orderBy: [{ stockQuantity: 'asc' }, { name: 'asc' }],
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.product.count({ where }),
    ]);

    return buildPaginatedResult(
      rows.map((row) => this.toOverviewItem(row)),
      total,
      query,
    );
  }

  /** One product's stock position — used by the adjustment screen. */
  async getStockItem(productId: string): Promise<StockOverviewItem> {
    const product = await this.prisma.product.findUnique({
      where: { id: productId },
      select: STOCK_PRODUCT_SELECT,
    });

    if (!product) {
      throw new NotFoundException('المنتج غير موجود');
    }

    return this.toOverviewItem(product);
  }

  /** The audit trail. Every stock change ever recorded, newest first. */
  async getMovements(query: ListMovementsQueryDto): Promise<PaginatedResult<StockMovementItem>> {
    const where: Prisma.StockMovementWhereInput = {
      ...(query.productId ? { productId: query.productId } : {}),
      ...(query.type ? { type: query.type } : {}),
      ...this.dateRangeFilter(query.from, query.to),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.stockMovement.findMany({
        where,
        select: {
          id: true,
          type: true,
          quantity: true,
          quantityAfter: true,
          referenceType: true,
          referenceId: true,
          reason: true,
          createdAt: true,
          product: { select: { id: true, name: true, sku: true, unit: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.stockMovement.count({ where }),
    ]);

    return buildPaginatedResult(rows, total, query);
  }

  /**
   * Record a physical stock count and adjust to match it.
   *
   * ## Why a transaction
   *
   * The delta is computed from a value read inside the same transaction that
   * writes the correction, and the write goes through the ledger's conditional
   * update. A sale committing at the same moment cannot be silently overwritten
   * by an adjustment based on a stale reading.
   *
   * ## Why a zero difference is an error, not a no-op
   *
   * If the shelf matches the system, there is nothing to record. Accepting it
   * would fill the ledger with meaningless zero-quantity rows and make real
   * corrections harder to find. The owner is told plainly instead.
   */
  async createAdjustment(dto: CreateAdjustmentDto): Promise<AdjustmentResult> {
    return this.prisma.$transaction(async (tx) => {
      // A locking read, not a plain one: `previousQuantity` is the number the
      // correction is measured against, so it must be the latest committed value
      // and must not be free to change before the write below.
      const [product] = await this.stockLedger.lockProductsForStockChange(tx, [dto.productId]);

      if (!product) {
        throw new NotFoundException('المنتج غير موجود');
      }

      const previousQuantity = product.stockQuantity;
      const difference = dto.countedQuantity - previousQuantity;

      if (difference === 0) {
        throw new BadRequestException(
          `رصيد النظام مطابق بالفعل للجرد ${dto.countedQuantity} لـ «${product.name}». ` +
            'لا يوجد ما يُعدَّل.',
        );
      }

      const movementType =
        difference > 0 ? StockMovementType.ADJUSTMENT_IN : StockMovementType.ADJUSTMENT_OUT;

      const movement =
        difference > 0
          ? await this.stockLedger.increaseStock(tx, {
              productId: product.id,
              type: movementType,
              quantity: difference,
              referenceType: STOCK_REFERENCE_TYPES.adjustment,
              reason: dto.reason,
            })
          : await this.stockLedger.decreaseStock(
              tx,
              {
                productId: product.id,
                type: movementType,
                quantity: Math.abs(difference),
                referenceType: STOCK_REFERENCE_TYPES.adjustment,
                reason: dto.reason,
              },
              // Read under FOR UPDATE above, so the resulting balance is arithmetic.
              { productLabel: product.name, lockedQuantity: previousQuantity },
            );

      return {
        productId: product.id,
        productName: product.name,
        previousQuantity,
        countedQuantity: dto.countedQuantity,
        difference,
        movementId: movement.movementId,
        movementType,
        quantityAfter: movement.quantityAfter,
      };
    });
  }

  /** Headline inventory figures for the dashboard and the inventory screen. */
  async getSummary(): Promise<InventorySummary> {
    const [aggregate] = await this.prisma.$queryRaw<
      Array<{ totalUnits: bigint | number | string | null; inventoryValue: string | null }>
    >(Prisma.sql`
      SELECT COALESCE(SUM(stock_quantity), 0)        AS "totalUnits",
             COALESCE(SUM(stock_quantity * cost_price), 0) AS "inventoryValue"
      FROM products
      WHERE is_active = TRUE
    `);

    const [totalProducts, lowStockCount, outOfStockCount] = await this.prisma.$transaction([
      this.prisma.product.count({ where: { isActive: true } }),
      this.prisma.product.count({ where: { isActive: true, ...this.lowStockWhere() } }),
      this.prisma.product.count({
        where: { isActive: true, stockQuantity: { lte: 0 } },
      }),
    ]);

    return {
      totalProducts,
      totalUnits: Number(aggregate?.totalUnits ?? 0),
      // Valuation at cost, never at selling price: this is money already spent.
      inventoryValue: money(aggregate?.inventoryValue ?? 0).toFixed(2),
      lowStockCount,
      outOfStockCount,
    };
  }

  /** The products that need reordering, most urgent first. */
  async getLowStockProducts(limit = 10): Promise<LowStockItem[]> {
    const rows = await this.prisma.product.findMany({
      where: { isActive: true, ...this.lowStockWhere() },
      select: { id: true, name: true, sku: true, stockQuantity: true, minimumStock: true },
      orderBy: [{ stockQuantity: 'asc' }, { name: 'asc' }],
      take: limit,
    });

    return rows.map((row) => ({
      ...row,
      shortfall: row.minimumStock - row.stockQuantity,
    }));
  }

  // ── Query helpers ─────────────────────────────────────────────────────────

  /**
   * "Low stock" compares two columns, so Prisma needs a field reference rather
   * than a constant: `stockQuantity <= minimumStock`.
   *
   * `stockQuantity > 0` is part of the definition — a product at zero is *out* of
   * stock, not low, and counting it in both totals would double-report it on the
   * dashboard. A `minimumStock` of 0 means "no reorder level set", so a product
   * with stock never counts as low.
   */
  private lowStockWhere(): Prisma.ProductWhereInput {
    return {
      stockQuantity: {
        gt: 0,
        lte: this.prisma.product.fields.minimumStock,
      },
    };
  }

  private stockStatusFilter(status?: string): Prisma.ProductWhereInput {
    if (status === 'out_of_stock') {
      return { stockQuantity: { lte: 0 } };
    }
    if (status === 'low_stock') {
      return this.lowStockWhere();
    }
    if (status === 'in_stock') {
      return {
        stockQuantity: {
          gt: this.prisma.product.fields.minimumStock,
        },
      };
    }
    return {};
  }

  private dateRangeFilter(from?: string, to?: string): Prisma.StockMovementWhereInput {
    if (!from && !to) {
      return {};
    }
    return {
      createdAt: {
        ...(from ? { gte: new Date(from) } : {}),
        ...(to ? { lte: new Date(to) } : {}),
      },
    };
  }

  private toOverviewItem(product: {
    id: string;
    name: string;
    sku: string | null;
    brand: string | null;
    unit: string;
    stockQuantity: number;
    minimumStock: number;
    costPrice: Prisma.Decimal;
    sellingPrice: Prisma.Decimal;
    isActive: boolean;
    category: { id: string; name: string } | null;
  }): StockOverviewItem {
    return {
      id: product.id,
      name: product.name,
      sku: product.sku,
      brand: product.brand,
      unit: product.unit,
      category: product.category,
      stockQuantity: product.stockQuantity,
      minimumStock: product.minimumStock,
      costPrice: product.costPrice.toString(),
      sellingPrice: product.sellingPrice.toString(),
      inventoryValue: money(product.costPrice.mul(product.stockQuantity)).toFixed(2),
      stockStatus: deriveStockStatus(product.stockQuantity, product.minimumStock),
      isActive: product.isActive,
    };
  }
}
