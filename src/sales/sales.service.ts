import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, StockMovementType } from '@prisma/client';

import {
  STOCK_REFERENCE_TYPES,
  STOCK_TRANSACTION_OPTIONS,
} from '../common/constants/stock.constants';
import {
  buildPaginatedResult,
  PaginatedResult,
  paginationSkip,
} from '../common/dto/pagination.dto';
import { lineAmount, money, sumMoney } from '../common/utils/money.util';
import { LockedProduct, StockLedgerService } from '../inventory/stock-ledger.service';
import { PrismaService } from '../prisma/prisma.service';
import { ListSaleReturnsQueryDto, ListSalesQueryDto } from './dto/list-sales-query.dto';
import { CreateSaleDto, CreateSaleReturnDto } from './dto/sale.dto';
import {
  SaleCreationResult,
  SaleDetail,
  SaleListItem,
  SaleReturnDetail,
  SaleReturnSummary,
} from './dto/sale-response.dto';

/**
 * Sales.
 *
 * ## The two things a sale must get right
 *
 * 1. **Stock is verified, never assumed.** The affected product rows are locked,
 *    the available quantity is checked against real committed values, and the
 *    decrement itself is a conditional update. Selling the last item twice is
 *    impossible, so stock can never go negative.
 *
 * 2. **The cost is frozen at the moment of sale.** Each line stores
 *    `unitCostAtSale`, copied from the product's weighted average cost inside this
 *    transaction. That single column is what keeps history honest: when the owner
 *    changes a product's cost next month — or buys the same item at a different
 *    price — this sale's profit does not move. Reports read `cogsLineTotal` from
 *    the line, never `product.costPrice`, so history is not recomputed from
 *    present-day values.
 *
 * Everything below runs in one transaction: the sale, its lines, the stock
 * movements and the quantity decrements are one indivisible fact.
 */
@Injectable()
export class SalesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stockLedger: StockLedgerService,
  ) {}

  async create(dto: CreateSaleDto): Promise<SaleCreationResult> {
    const result = await this.prisma.$transaction(async (tx) => {
      const requestedIds = dto.items.map((item) => item.productId);

      if (new Set(requestedIds).size !== requestedIds.length) {
        throw new BadRequestException(
          'لا يمكن أن يظهر المنتج نفسه في أكثر من بند في عملية البيع. اجمع الكميات في بند واحد.',
        );
      }

      const lockedProducts = await this.stockLedger.lockProductsForStockChange(tx, requestedIds);
      const productById = new Map(lockedProducts.map((product) => [product.id, product]));

      const missing = requestedIds.filter((id) => !productById.has(id));
      if (missing.length > 0) {
        throw new BadRequestException(
          `تعذّر العثور على منتج واحد أو أكثر (${missing.length} مفقود).`,
        );
      }

      // Validate every line before writing anything. A failure halfway through
      // would roll back anyway, but checking first means the owner sees *all* the
      // problems in one message rather than fixing them one round trip at a time.
      const stockProblems: string[] = [];

      for (const item of dto.items) {
        const product = productById.get(item.productId) as LockedProduct;

        if (!product.isActive) {
          stockProblems.push(`«${product.name}» معطّل ولا يمكن بيعه.`);
          continue;
        }

        if (item.quantity > product.stockQuantity) {
          stockProblems.push(
            `المتوفر ${product.stockQuantity} × «${product.name}»، والمطلوب ${item.quantity}.`,
          );
        }
      }

      if (stockProblems.length > 0) {
        throw new ConflictException(
          stockProblems.length === 1
            ? stockProblems[0]
            : `لا يمكن إتمام عملية البيع:\n• ${stockProblems.join('\n• ')}`,
        );
      }

      const lines = dto.items.map((item) => {
        const product = productById.get(item.productId) as LockedProduct;

        // The price is the owner's decision; the fallback is the catalogue price.
        const unitPrice = money(item.unitPrice ?? product.sellingPrice);
        // The cost is ours: taken from the locked row, which a client cannot set.
        const unitCostAtSale = product.costPrice;

        return {
          productId: product.id,
          productName: product.name,
          quantity: item.quantity,
          unitPrice,
          unitCostAtSale,
          lineTotal: lineAmount(item.quantity, unitPrice),
          cogsLineTotal: lineAmount(item.quantity, unitCostAtSale),
        };
      });

      const totalAmount = sumMoney(lines.map((line) => line.lineTotal));

      const sale = await tx.sale.create({
        data: {
          saleDate: new Date(dto.saleDate),
          totalAmount,
          notes: dto.notes ?? null,
          items: {
            create: lines.map((line) => ({
              productId: line.productId,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              unitCostAtSale: line.unitCostAtSale,
              lineTotal: line.lineTotal,
              cogsLineTotal: line.cogsLineTotal,
            })),
          },
        },
        select: { id: true },
      });

      // Iterate in the locked order (ascending id) so concurrent multi-line sales
      // cannot deadlock on each other's rows.
      for (const product of lockedProducts) {
        const line = lines.find((candidate) => candidate.productId === product.id);
        if (!line) {
          continue;
        }

        await this.stockLedger.decreaseStock(
          tx,
          {
            productId: product.id,
            type: StockMovementType.SALE,
            quantity: line.quantity,
            referenceType: STOCK_REFERENCE_TYPES.sale,
            referenceId: sale.id,
          },
          // `product` was read FOR UPDATE at the top of this transaction, so its
          // quantity is current and the ledger need not read the row back.
          { productLabel: product.name, lockedQuantity: product.stockQuantity },
        );
      }

      return {
        saleId: sale.id,
        lines: lines.map((line) => ({
          productId: line.productId,
          productName: line.productName,
          quantity: line.quantity,
          unitPrice: line.unitPrice.toString(),
          unitCostAtSale: line.unitCostAtSale.toString(),
          lineTotal: line.lineTotal.toString(),
        })),
      };
    }, STOCK_TRANSACTION_OPTIONS);

    const sale = await this.findOne(result.saleId);

    return { sale, lines: result.lines };
  }

  async findAll(query: ListSalesQueryDto): Promise<PaginatedResult<SaleListItem>> {
    const where: Prisma.SaleWhereInput = {
      ...(query.productId ? { items: { some: { productId: query.productId } } } : {}),
      ...(query.from || query.to
        ? {
            saleDate: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.sale.findMany({
        where,
        select: this.listSelect(),
        orderBy: { saleDate: 'desc' },
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.sale.count({ where }),
    ]);

    return buildPaginatedResult(
      rows.map((row) => this.toListItem(row)),
      total,
      query,
    );
  }

  async findOne(id: string): Promise<SaleDetail> {
    const sale = await this.prisma.sale.findUnique({
      where: { id },
      select: {
        ...this.listSelect(),
        items: {
          select: {
            id: true,
            productId: true,
            quantity: true,
            unitPrice: true,
            unitCostAtSale: true,
            lineTotal: true,
            cogsLineTotal: true,
            product: { select: { name: true, sku: true, unit: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
        returns: {
          select: this.returnSummarySelect(),
          orderBy: { returnDate: 'desc' },
        },
      },
    });

    if (!sale) {
      throw new NotFoundException('عملية البيع غير موجودة');
    }

    const items = sale.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      productName: item.product.name,
      productSku: item.product.sku,
      productUnit: item.product.unit,
      quantity: item.quantity,
      unitPrice: item.unitPrice.toFixed(2),
      unitCostAtSale: item.unitCostAtSale.toString(),
      lineTotal: item.lineTotal.toFixed(2),
      cogsLineTotal: item.cogsLineTotal.toFixed(2),
      grossProfit: money(item.lineTotal.sub(item.cogsLineTotal)).toFixed(2),
    }));

    const returnTotals = {
      revenue: sumMoney(sale.returns.map((row) => row.totalAmount)).toFixed(2),
      cogs: sumMoney(sale.returns.map((row) => row.cogsAmount)).toFixed(2),
      grossProfit: money(
        sale.returns.reduce(
          (total, row) => total.add(row.totalAmount).sub(row.cogsAmount),
          new Prisma.Decimal(0),
        ),
      ).toFixed(2),
    };

    const revenue = sumMoney(items.map((item) => item.lineTotal));
    const cogs = sumMoney(items.map((item) => item.cogsLineTotal));

    return {
      ...this.toListItem(sale),
      items,
      returns: sale.returns.map((row) => this.toReturnSummary(row)),
      totals: {
        revenue: revenue.toFixed(2),
        cogs: cogs.toFixed(2),
        grossProfit: money(revenue.sub(cogs)).toFixed(2),
      },
      returnTotals,
    };
  }

  // ── Sales returns ─────────────────────────────────────────────────────────

  /**
   * A customer brings goods back.
   *
   * Three things reverse together, inside one transaction:
   *   • stock increases — the goods are physically on the shelf again,
   *   • revenue decreases by the price originally charged,
   *   • COGS reverses at the cost **captured when the goods left**, read from the
   *     original sale line. Using today's cost would make a return of an old sale
   *     change the profit of that old sale, which is exactly what
   *     `unitCostAtSale` exists to prevent.
   *
   * Quantities are limited to what was sold minus what has already come back, so
   * the same item cannot be refunded twice. The original sale is never modified.
   */
  async createReturn(saleId: string, dto: CreateSaleReturnDto): Promise<SaleReturnDetail> {
    const returnId = await this.prisma.$transaction(async (tx) => {
      const sale = await tx.sale.findUnique({
        where: { id: saleId },
        select: {
          id: true,
          items: {
            select: { productId: true, quantity: true, unitPrice: true, unitCostAtSale: true },
          },
        },
      });

      if (!sale) {
        throw new NotFoundException('عملية البيع غير موجودة');
      }

      const saleLines = new Map(sale.items.map((item) => [item.productId, item]));

      const requestedIds = dto.items.map((item) => item.productId);
      if (new Set(requestedIds).size !== requestedIds.length) {
        throw new BadRequestException('لا يمكن أن يظهر المنتج نفسه في أكثر من بند في المرتجع.');
      }

      const alreadyReturned = await tx.saleReturnItem.groupBy({
        by: ['productId'],
        where: { saleReturn: { saleId } },
        _sum: { quantity: true },
      });
      const returnedByProduct = new Map(
        alreadyReturned.map((row) => [row.productId, row._sum.quantity ?? 0]),
      );

      for (const item of dto.items) {
        const line = saleLines.get(item.productId);

        if (!line) {
          throw new BadRequestException(
            'أحد بنود المرتجع يشير إلى منتج غير موجود في عملية البيع هذه.',
          );
        }

        const available = line.quantity - (returnedByProduct.get(item.productId) ?? 0);

        if (item.quantity > available) {
          throw new ConflictException(
            `لا يمكن إرجاع ${item.quantity} وحدة — المتبقي القابل للإرجاع من هذه العملية ` +
              `${available} من أصل ${line.quantity}.`,
          );
        }
      }

      const lockedProducts = await this.stockLedger.lockProductsForStockChange(tx, requestedIds);

      const lines = dto.items.map((item) => {
        const saleLine = saleLines.get(item.productId) as {
          productId: string;
          quantity: number;
          unitPrice: Prisma.Decimal;
          unitCostAtSale: Prisma.Decimal;
        };

        return {
          productId: item.productId,
          quantity: item.quantity,
          // Both figures come from the original sale, so the reversal is exact.
          unitPrice: money(saleLine.unitPrice),
          unitCostAtSale: saleLine.unitCostAtSale,
          lineTotal: lineAmount(item.quantity, saleLine.unitPrice),
          cogsLineTotal: lineAmount(item.quantity, saleLine.unitCostAtSale),
        };
      });

      const totalAmount = sumMoney(lines.map((line) => line.lineTotal));
      const cogsAmount = sumMoney(lines.map((line) => line.cogsLineTotal));

      const saleReturn = await tx.saleReturn.create({
        data: {
          saleId,
          returnDate: new Date(dto.returnDate),
          totalAmount,
          cogsAmount,
          reason: dto.reason,
          items: {
            create: lines.map((line) => ({
              productId: line.productId,
              quantity: line.quantity,
              unitPrice: line.unitPrice,
              unitCostAtSale: line.unitCostAtSale,
              lineTotal: line.lineTotal,
              cogsLineTotal: line.cogsLineTotal,
            })),
          },
        },
        select: { id: true },
      });

      // Goods come back at the cost they left at, which is what the reversal
      // above booked. The weighted average cost is intentionally untouched: it
      // describes the value of what remains on the shelf.
      for (const product of lockedProducts) {
        const line = lines.find((candidate) => candidate.productId === product.id);
        if (!line) {
          continue;
        }

        await this.stockLedger.increaseStock(tx, {
          productId: product.id,
          type: StockMovementType.SALE_RETURN,
          quantity: line.quantity,
          referenceType: STOCK_REFERENCE_TYPES.saleReturn,
          referenceId: saleReturn.id,
          reason: dto.reason,
        });
      }

      return saleReturn.id;
    }, STOCK_TRANSACTION_OPTIONS);

    return this.findOneReturn(returnId);
  }

  async findReturns(query: ListSaleReturnsQueryDto): Promise<PaginatedResult<SaleReturnSummary>> {
    const where: Prisma.SaleReturnWhereInput = {
      ...(query.productId ? { items: { some: { productId: query.productId } } } : {}),
      ...(query.from || query.to
        ? {
            returnDate: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.saleReturn.findMany({
        where,
        select: this.returnSummarySelect(),
        orderBy: { returnDate: 'desc' },
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.saleReturn.count({ where }),
    ]);

    return buildPaginatedResult(
      rows.map((row) => this.toReturnSummary(row)),
      total,
      query,
    );
  }

  async findOneReturn(id: string): Promise<SaleReturnDetail> {
    const saleReturn = await this.prisma.saleReturn.findUnique({
      where: { id },
      select: {
        ...this.returnSummarySelect(),
        items: {
          select: {
            id: true,
            productId: true,
            quantity: true,
            unitPrice: true,
            unitCostAtSale: true,
            lineTotal: true,
            cogsLineTotal: true,
            product: { select: { name: true, sku: true, unit: true } },
          },
        },
      },
    });

    if (!saleReturn) {
      throw new NotFoundException('مرتجع البيع غير موجود');
    }

    return {
      ...this.toReturnSummary(saleReturn),
      items: saleReturn.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        productName: item.product.name,
        productSku: item.product.sku,
        productUnit: item.product.unit,
        quantity: item.quantity,
        unitPrice: item.unitPrice.toFixed(2),
        unitCostAtSale: item.unitCostAtSale.toString(),
        lineTotal: item.lineTotal.toFixed(2),
        cogsLineTotal: item.cogsLineTotal.toFixed(2),
      })),
    };
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  private listSelect() {
    return {
      id: true,
      saleDate: true,
      totalAmount: true,
      notes: true,
      createdAt: true,
      items: { select: { quantity: true } },
      returns: { select: { totalAmount: true } },
    } satisfies Prisma.SaleSelect;
  }

  private returnSummarySelect() {
    return {
      id: true,
      saleId: true,
      returnDate: true,
      totalAmount: true,
      cogsAmount: true,
      reason: true,
      createdAt: true,
      items: { select: { quantity: true } },
    } satisfies Prisma.SaleReturnSelect;
  }

  private toListItem(sale: {
    id: string;
    saleDate: Date;
    totalAmount: Prisma.Decimal;
    notes: string | null;
    createdAt: Date;
    items: Array<{ quantity: number }>;
    returns: Array<{ totalAmount: Prisma.Decimal }>;
  }): SaleListItem {
    return {
      id: sale.id,
      saleDate: sale.saleDate,
      totalAmount: sale.totalAmount.toFixed(2),
      notes: sale.notes,
      createdAt: sale.createdAt,
      lineCount: sale.items.length,
      totalUnits: sale.items.reduce((total, item) => total + item.quantity, 0),
      returnedAmount: sumMoney(sale.returns.map((row) => row.totalAmount)).toFixed(2),
    };
  }

  private toReturnSummary(row: {
    id: string;
    saleId: string | null;
    returnDate: Date;
    totalAmount: Prisma.Decimal;
    cogsAmount: Prisma.Decimal;
    reason: string;
    createdAt: Date;
    items: Array<{ quantity: number }>;
  }): SaleReturnSummary {
    return {
      id: row.id,
      saleId: row.saleId,
      returnDate: row.returnDate,
      totalAmount: row.totalAmount.toFixed(2),
      cogsAmount: row.cogsAmount.toFixed(2),
      reason: row.reason,
      createdAt: row.createdAt,
      itemCount: row.items.length,
      totalUnits: row.items.reduce((total, item) => total + item.quantity, 0),
    };
  }
}
