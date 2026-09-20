import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma, StockMovementType } from '@prisma/client';

import { StockReferenceType } from '../common/constants/stock.constants';

/** Everything needed to write one line of the stock ledger. */
export interface StockMovementInput {
  productId: string;
  type: StockMovementType;
  /** Signed: positive adds stock, negative removes it. Never zero. */
  quantity: number;
  referenceType: StockReferenceType;
  referenceId?: string;
  reason?: string;
}

/** Result of a ledger write: the movement id and the resulting on-hand quantity. */
export interface StockMovementResult {
  movementId: string;
  quantityAfter: number;
}

/**
 * What a decrease may optionally tell the ledger about the row it already read.
 *
 * `lockedQuantity` is the on-hand quantity as read **inside this transaction
 * under `FOR UPDATE`**. A caller that holds that lock knows the exact value the
 * conditional update will produce (no other transaction can change the row
 * before the transaction ends), so the ledger can record it without reading the
 * row back — one fewer round trip per line. A caller that has not locked the row
 * omits it and the ledger reads the result back instead.
 */
export interface DecreaseStockContext {
  /** Fallback label for the "insufficient stock" message. */
  productLabel?: string;
  lockedQuantity?: number;
}

/** A product row read under a row lock, for a stock-affecting calculation. */
export interface LockedProduct {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  stockQuantity: number;
  costPrice: Prisma.Decimal;
  /** Retail price, so a sale can fall back to it without a second query. */
  sellingPrice: Prisma.Decimal;
  minimumStock: number;
  isActive: boolean;
}

/**
 * The single gateway for every change to `products.stock_quantity`.
 *
 * Nothing else in the codebase may write to that column. Routing all stock
 * changes through these two methods buys three properties that are expensive to
 * retrofit later:
 *
 *   1. **A movement is always written.** It is impossible to change stock without
 *      leaving a ledger row, because the only code that can change stock also
 *      writes the movement — in the same transaction, in the same call.
 *
 *   2. **Stock can never go negative.** A decrease is issued as a *conditional*
 *      atomic `UPDATE ... WHERE stock_quantity >= ?`. Two concurrent sales of the
 *      last item cannot both succeed: the second one matches zero rows and is
 *      rejected. Re-reading the value and comparing it in JavaScript would leave
 *      a race window between the read and the write; this does not.
 *
 *   3. **The resulting balance is recorded.** `quantityAfter` lets the owner audit
 *      a product's history without replaying every movement from the beginning,
 *      and makes a discrepancy obvious rather than silent.
 *
 * ## Callers must pass a transaction client
 *
 * Every method takes `tx` rather than opening its own transaction. A sale is
 * "write the sale, write its items, move the stock" — all of it or none of it.
 * Opening a nested transaction here would defeat that.
 *
 * ## Lock ordering
 *
 * When a document touches several products, callers must iterate them in a
 * stable order (sorted by id) so that two concurrent documents lock rows in the
 * same sequence. Without that, two multi-line transactions can deadlock.
 * `lockProductsForStockChange` returns rows already in that order.
 */
@Injectable()
export class StockLedgerService {
  /**
   * Read products with a row lock, in a stable order.
   *
   * ## Why this exists
   *
   * MySQL's default isolation level is REPEATABLE READ, which means a plain
   * `SELECT` answers from a snapshot taken at the start of the transaction. A
   * purchase that computes a new weighted average cost from such a snapshot can
   * silently overwrite a cost that another transaction committed in the
   * meantime.
   *
   * `SELECT ... FOR UPDATE` is a *locking* read: it returns the latest committed
   * row and holds an exclusive lock until the transaction ends. Callers therefore
   * see real current values and cannot interleave with another document touching
   * the same product.
   *
   * `ORDER BY id` is part of the contract, not decoration: two transactions that
   * lock the same set of rows in the same order cannot deadlock, which is
   * precisely what happens when rows are locked in whatever order the request
   * body happened to list them.
   *
   * Rows are returned in ascending id order and deduplicated. Products that do
   * not exist are simply absent — the caller must check for them, because only
   * the caller knows the right error message.
   */
  async lockProductsForStockChange(
    tx: Prisma.TransactionClient,
    productIds: string[],
  ): Promise<LockedProduct[]> {
    const orderedIds = [...new Set(productIds)].sort();

    if (orderedIds.length === 0) {
      return [];
    }

    return tx.$queryRaw<LockedProduct[]>(Prisma.sql`
      SELECT id,
             name,
             sku,
             unit,
             stock_quantity AS stockQuantity,
             cost_price     AS costPrice,
             selling_price  AS sellingPrice,
             minimum_stock  AS minimumStock,
             is_active      AS isActive
      FROM products
      WHERE id IN (${Prisma.join(orderedIds)})
      ORDER BY id
      FOR UPDATE
    `);
  }

  /** Add stock (purchase, sales return, adjustment up, opening stock). */
  async increaseStock(
    tx: Prisma.TransactionClient,
    input: StockMovementInput,
  ): Promise<StockMovementResult> {
    if (input.quantity <= 0) {
      throw new ConflictException('حركة الزيادة تتطلب كمية موجبة');
    }

    const product = await tx.product.update({
      where: { id: input.productId },
      data: { stockQuantity: { increment: input.quantity } },
      select: { stockQuantity: true },
    });

    return this.record(tx, input, product.stockQuantity);
  }

  /**
   * Remove stock (sale, purchase return, adjustment down).
   *
   * `quantity` is positive; it is negated when the ledger row is written.
   */
  async decreaseStock(
    tx: Prisma.TransactionClient,
    input: StockMovementInput,
    context: DecreaseStockContext = {},
  ): Promise<StockMovementResult> {
    if (input.quantity <= 0) {
      throw new ConflictException('حركة النقصان تتطلب كمية موجبة');
    }

    // The guard lives in the WHERE clause, so the check and the write are one
    // atomic step. Under REPEATABLE READ, MySQL re-evaluates this predicate
    // against the latest committed row when a concurrent update was in flight —
    // which is exactly the behaviour a stock system needs.
    const updated = await tx.product.updateMany({
      where: { id: input.productId, stockQuantity: { gte: input.quantity } },
      data: { stockQuantity: { decrement: input.quantity } },
    });

    if (updated.count === 0) {
      // Nothing changed, so there is nothing to roll back — the caller's
      // transaction can simply be aborted with a message the owner can act on.
      const current = await tx.product.findUnique({
        where: { id: input.productId },
        select: { name: true, stockQuantity: true },
      });

      const label = current?.name ?? context.productLabel ?? input.productId;
      const available = current?.stockQuantity ?? 0;

      throw new ConflictException(
        `لا يتوفر مخزون كافٍ لـ «${label}». المتوفر: ${available}، المطلوب: ${input.quantity}.`,
      );
    }

    // When the caller locked this row earlier in the transaction, the post-update
    // value is arithmetic rather than a read: the lock guarantees no one else has
    // changed it in between.
    const quantityAfter =
      context.lockedQuantity === undefined
        ? (
            await tx.product.findUniqueOrThrow({
              where: { id: input.productId },
              select: { stockQuantity: true },
            })
          ).stockQuantity
        : context.lockedQuantity - input.quantity;

    // The ledger stores a *signed* quantity: an outflow is negative. The public
    // API of this method takes a positive magnitude because "decrease stock by 5"
    // is how callers think; the sign is applied here so that summing the ledger
    // for a product always reproduces its on-hand quantity.
    return this.record(tx, { ...input, quantity: -input.quantity }, quantityAfter);
  }

  /**
   * Write the ledger row. Private: only the two methods above may move stock.
   *
   * `quantity` is already signed by the caller, and it is never zero — a movement
   * that changes nothing would only add noise to the audit trail.
   */
  private async record(
    tx: Prisma.TransactionClient,
    input: StockMovementInput,
    quantityAfter: number,
  ): Promise<StockMovementResult> {
    if (input.quantity === 0) {
      throw new ConflictException('يجب أن تغيّر حركة المخزون الكمية');
    }

    const movement = await tx.stockMovement.create({
      data: {
        productId: input.productId,
        type: input.type,
        quantity: input.quantity,
        quantityAfter,
        referenceType: input.referenceType,
        referenceId: input.referenceId ?? null,
        reason: input.reason ?? null,
      },
      select: { id: true },
    });

    return { movementId: movement.id, quantityAfter };
  }
}
