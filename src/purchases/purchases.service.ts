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
import { cost, lineAmount, money, sumMoney, weightedAverageCost } from '../common/utils/money.util';
import { LockedProduct, StockLedgerService } from '../inventory/stock-ledger.service';
import { PrismaService } from '../prisma/prisma.service';
import { ListPurchaseReturnsQueryDto, ListPurchasesQueryDto } from './dto/list-purchases-query.dto';
import { CreatePurchaseDto, CreatePurchaseReturnDto } from './dto/purchase.dto';
import {
  PurchaseCreationResult,
  PurchaseDetail,
  PurchaseListItem,
  PurchaseReturnDetail,
  PurchaseReturnSummary,
} from './dto/purchase-response.dto';

/**
 * Purchasing.
 *
 * A purchase is where stock enters the shop and where the weighted average cost
 * is recalculated. Both of those must happen together or not at all, so the whole
 * operation runs inside one transaction:
 *
 *   1. validate the supplier and every product,
 *   2. **lock** the affected product rows (see `lockProductsForStockChange`),
 *   3. compute every line total and the document total on the server,
 *   4. write the purchase and its lines,
 *   5. for each line: recalculate the weighted average cost, then move the stock
 *      — the ledger writes the movement and the new on-hand quantity.
 *
 * If any step fails, the transaction rolls back and the shop's stock and costs are
 * exactly as they were. There is no state in which a purchase exists but its stock
 * does not, or stock moved without a document explaining why.
 */
@Injectable()
export class PurchasesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stockLedger: StockLedgerService,
  ) {}

  async create(dto: CreatePurchaseDto): Promise<PurchaseCreationResult> {
    const result = await this.prisma.$transaction(async (tx) => {
      const supplier = await tx.supplier.findUnique({
        where: { id: dto.supplierId },
        select: { id: true, name: true, isActive: true },
      });

      if (!supplier) {
        throw new BadRequestException('المورّد المحدَّد غير موجود');
      }

      const requestedIds = dto.items.map((item) => item.productId);

      // A repeated product would make the weighted average ambiguous: two lines at
      // different costs are not the same as one averaged line, and the owner almost
      // certainly meant to edit a line rather than add it twice.
      if (new Set(requestedIds).size !== requestedIds.length) {
        throw new BadRequestException(
          'لا يمكن أن يظهر المنتج نفسه في أكثر من بند في عملية الشراء. اجمع الكميات في بند واحد.',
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

      const lines = dto.items.map((item) => {
        const unitCost = cost(item.unitCost);
        return {
          productId: item.productId,
          quantity: item.quantity,
          unitCost,
          lineTotal: lineAmount(item.quantity, unitCost),
        };
      });

      const totalAmount = sumMoney(lines.map((line) => line.lineTotal));

      const purchase = await tx.purchase.create({
        data: {
          supplierId: dto.supplierId,
          purchaseDate: new Date(dto.purchaseDate),
          totalAmount,
          notes: dto.notes ?? null,
          items: {
            create: lines.map((line) => ({
              productId: line.productId,
              quantity: line.quantity,
              unitCost: line.unitCost,
              lineTotal: line.lineTotal,
            })),
          },
        },
        select: { id: true },
      });

      const costUpdates: PurchaseCreationResult['costUpdates'] = [];

      // Iterate in the locked order (ascending id) so concurrent purchases cannot
      // deadlock on each other's rows.
      for (const product of lockedProducts) {
        const line = lines.find((candidate) => candidate.productId === product.id);
        if (!line) {
          continue;
        }

        const newAverageCost = this.recalculateAverageCost(product, line.quantity, line.unitCost);

        // Cost first: the weighted average is computed from the quantity held
        // *before* this delivery arrived.
        await tx.product.update({
          where: { id: product.id },
          data: { costPrice: newAverageCost },
        });

        await this.stockLedger.increaseStock(tx, {
          productId: product.id,
          type: StockMovementType.PURCHASE,
          quantity: line.quantity,
          referenceType: STOCK_REFERENCE_TYPES.purchase,
          referenceId: purchase.id,
        });

        costUpdates.push({
          productId: product.id,
          productName: product.name,
          previousCost: product.costPrice.toString(),
          newCost: newAverageCost.toString(),
          quantityAdded: line.quantity,
        });
      }

      return { purchaseId: purchase.id, costUpdates, supplierName: supplier.name };
    }, STOCK_TRANSACTION_OPTIONS);

    const purchase = await this.findOne(result.purchaseId);

    return { purchase, costUpdates: result.costUpdates };
  }

  async findAll(query: ListPurchasesQueryDto): Promise<PaginatedResult<PurchaseListItem>> {
    const where = this.buildFilter(query);

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.purchase.findMany({
        where,
        select: this.listSelect(),
        orderBy: { purchaseDate: 'desc' },
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.purchase.count({ where }),
    ]);

    return buildPaginatedResult(
      rows.map((row) => this.toListItem(row)),
      total,
      query,
    );
  }

  async findOne(id: string): Promise<PurchaseDetail> {
    const purchase = await this.prisma.purchase.findUnique({
      where: { id },
      select: {
        ...this.listSelect(),
        items: {
          select: {
            id: true,
            productId: true,
            quantity: true,
            unitCost: true,
            lineTotal: true,
            product: { select: { name: true, sku: true, unit: true } },
          },
          orderBy: { createdAt: 'asc' },
        },
        purchaseReturns: {
          select: this.returnSummarySelect(),
          orderBy: { returnDate: 'desc' },
        },
      },
    });

    if (!purchase) {
      throw new NotFoundException('عملية الشراء غير موجودة');
    }

    return {
      ...this.toListItem(purchase),
      items: purchase.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        productName: item.product.name,
        productSku: item.product.sku,
        productUnit: item.product.unit,
        quantity: item.quantity,
        unitCost: item.unitCost.toString(),
        lineTotal: item.lineTotal.toString(),
      })),
      returns: purchase.purchaseReturns.map((row) => this.toReturnSummary(row)),
    };
  }

  // ── Purchase returns ──────────────────────────────────────────────────────

  /**
   * Send goods back to the supplier.
   *
   * The unit cost comes from the original purchase line, never from the request:
   * a return reverses the cost that was actually paid. Quantities are validated
   * against what was bought minus what has already gone back, so the same carton
   * cannot be returned twice.
   *
   * The weighted average cost is deliberately left unchanged. Goods leave at the
   * average they were carried at, so the cost of what remains is unaffected — the
   * alternative (recomputing the average from the original invoice price) would
   * make the inventory valuation depend on the order returns happened to arrive in.
   */
  async createReturn(
    purchaseId: string,
    dto: CreatePurchaseReturnDto,
  ): Promise<PurchaseReturnDetail> {
    const returnId = await this.prisma.$transaction(async (tx) => {
      const purchase = await tx.purchase.findUnique({
        where: { id: purchaseId },
        select: {
          id: true,
          supplierId: true,
          items: { select: { productId: true, quantity: true, unitCost: true } },
        },
      });

      if (!purchase) {
        throw new NotFoundException('عملية الشراء غير موجودة');
      }

      const purchaseLines = new Map(purchase.items.map((item) => [item.productId, item]));

      const requestedIds = dto.items.map((item) => item.productId);
      if (new Set(requestedIds).size !== requestedIds.length) {
        throw new BadRequestException('لا يمكن أن يظهر المنتج نفسه في أكثر من بند في المرتجع.');
      }

      // How much of each product has already been returned against this purchase.
      const alreadyReturned = await tx.purchaseReturnItem.groupBy({
        by: ['productId'],
        where: { purchaseReturn: { purchaseId } },
        _sum: { quantity: true },
      });
      const returnedByProduct = new Map(
        alreadyReturned.map((row) => [row.productId, row._sum.quantity ?? 0]),
      );

      for (const item of dto.items) {
        const line = purchaseLines.get(item.productId);

        if (!line) {
          throw new BadRequestException(
            'أحد بنود المرتجع يشير إلى منتج غير موجود في عملية الشراء هذه.',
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
        const purchaseLine = purchaseLines.get(item.productId) as {
          productId: string;
          quantity: number;
          unitCost: Prisma.Decimal;
        };

        return {
          productId: item.productId,
          quantity: item.quantity,
          unitCost: cost(purchaseLine.unitCost),
          lineTotal: lineAmount(item.quantity, purchaseLine.unitCost),
        };
      });

      const totalAmount = sumMoney(lines.map((line) => line.lineTotal));

      const purchaseReturn = await tx.purchaseReturn.create({
        data: {
          purchaseId,
          supplierId: purchase.supplierId,
          returnDate: new Date(dto.returnDate),
          totalAmount,
          reason: dto.reason,
          items: {
            create: lines.map((line) => ({
              productId: line.productId,
              quantity: line.quantity,
              unitCost: line.unitCost,
              lineTotal: line.lineTotal,
            })),
          },
        },
        select: { id: true },
      });

      for (const product of lockedProducts) {
        const line = lines.find((candidate) => candidate.productId === product.id);
        if (!line) {
          continue;
        }

        // Reducing stock can fail if the goods were already sold. That is correct
        // and the message says so: you cannot send back what is no longer there.
        await this.stockLedger.decreaseStock(
          tx,
          {
            productId: product.id,
            type: StockMovementType.PURCHASE_RETURN,
            quantity: line.quantity,
            referenceType: STOCK_REFERENCE_TYPES.purchaseReturn,
            referenceId: purchaseReturn.id,
            reason: dto.reason,
          },
          // Read FOR UPDATE earlier in this transaction, so the resulting quantity
          // is known without another read.
          {
            productLabel: `${product.name} (purchase return)`,
            lockedQuantity: product.stockQuantity,
          },
        );
      }

      return purchaseReturn.id;
    }, STOCK_TRANSACTION_OPTIONS);

    return this.findOneReturn(returnId);
  }

  async findReturns(
    query: ListPurchaseReturnsQueryDto,
  ): Promise<PaginatedResult<PurchaseReturnSummary>> {
    const where: Prisma.PurchaseReturnWhereInput = {
      ...(query.supplierId ? { supplierId: query.supplierId } : {}),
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
      this.prisma.purchaseReturn.findMany({
        where,
        select: this.returnSummarySelect(),
        orderBy: { returnDate: 'desc' },
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.purchaseReturn.count({ where }),
    ]);

    return buildPaginatedResult(
      rows.map((row) => this.toReturnSummary(row)),
      total,
      query,
    );
  }

  async findOneReturn(id: string): Promise<PurchaseReturnDetail> {
    const purchaseReturn = await this.prisma.purchaseReturn.findUnique({
      where: { id },
      select: {
        ...this.returnSummarySelect(),
        items: {
          select: {
            id: true,
            productId: true,
            quantity: true,
            unitCost: true,
            lineTotal: true,
            product: { select: { name: true, sku: true, unit: true } },
          },
        },
      },
    });

    if (!purchaseReturn) {
      throw new NotFoundException('مرتجع الشراء غير موجود');
    }

    return {
      ...this.toReturnSummary(purchaseReturn),
      items: purchaseReturn.items.map((item) => ({
        id: item.id,
        productId: item.productId,
        productName: item.product.name,
        productSku: item.product.sku,
        productUnit: item.product.unit,
        quantity: item.quantity,
        unitCost: item.unitCost.toString(),
        lineTotal: item.lineTotal.toString(),
      })),
    };
  }

  // ── Internals ─────────────────────────────────────────────────────────────

  /**
   * Weighted average cost, delegated to the shared money utility.
   *
   * `previousCost` is recorded for the response only; the stored value comes from
   * `weightedAverageCost`, which is the single definition of the formula used by
   * this system.
   */
  private recalculateAverageCost(
    product: LockedProduct,
    incomingQuantity: number,
    incomingUnitCost: Prisma.Decimal,
  ): Prisma.Decimal {
    return weightedAverageCost({
      currentQuantity: product.stockQuantity,
      currentAverageCost: product.costPrice,
      incomingQuantity,
      incomingUnitCost,
    });
  }

  private buildFilter(query: ListPurchasesQueryDto): Prisma.PurchaseWhereInput {
    return {
      ...(query.supplierId ? { supplierId: query.supplierId } : {}),
      ...(query.productId ? { items: { some: { productId: query.productId } } } : {}),
      ...(query.from || query.to
        ? {
            purchaseDate: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
    };
  }

  private listSelect() {
    return {
      id: true,
      purchaseDate: true,
      totalAmount: true,
      notes: true,
      createdAt: true,
      supplier: { select: { id: true, name: true } },
      items: { select: { quantity: true } },
      purchaseReturns: { select: { totalAmount: true } },
    } satisfies Prisma.PurchaseSelect;
  }

  private returnSummarySelect() {
    return {
      id: true,
      purchaseId: true,
      returnDate: true,
      totalAmount: true,
      reason: true,
      createdAt: true,
      supplier: { select: { id: true, name: true } },
      items: { select: { quantity: true } },
    } satisfies Prisma.PurchaseReturnSelect;
  }

  private toListItem(purchase: {
    id: string;
    purchaseDate: Date;
    totalAmount: Prisma.Decimal;
    notes: string | null;
    createdAt: Date;
    supplier: { id: string; name: string } | null;
    items: Array<{ quantity: number }>;
    purchaseReturns: Array<{ totalAmount: Prisma.Decimal }>;
  }): PurchaseListItem {
    return {
      id: purchase.id,
      supplier: purchase.supplier,
      purchaseDate: purchase.purchaseDate,
      totalAmount: purchase.totalAmount.toFixed(2),
      notes: purchase.notes,
      createdAt: purchase.createdAt,
      lineCount: purchase.items.length,
      totalUnits: purchase.items.reduce((total, item) => total + item.quantity, 0),
      returnedAmount: money(
        purchase.purchaseReturns.reduce(
          (total, current) => total.add(current.totalAmount),
          new Prisma.Decimal(0),
        ),
      ).toFixed(2),
    };
  }

  private toReturnSummary(row: {
    id: string;
    purchaseId: string | null;
    returnDate: Date;
    totalAmount: Prisma.Decimal;
    reason: string;
    createdAt: Date;
    supplier: { id: string; name: string } | null;
    items: Array<{ quantity: number }>;
  }): PurchaseReturnSummary {
    return {
      id: row.id,
      purchaseId: row.purchaseId,
      supplier: row.supplier,
      returnDate: row.returnDate,
      totalAmount: row.totalAmount.toFixed(2),
      reason: row.reason,
      createdAt: row.createdAt,
      itemCount: row.items.length,
      totalUnits: row.items.reduce((total, item) => total + item.quantity, 0),
    };
  }
}
