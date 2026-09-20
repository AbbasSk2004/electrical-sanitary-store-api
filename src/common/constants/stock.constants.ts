import { StockMovementType } from '@prisma/client';

/**
 * What a stock movement can be attributed to.
 *
 * These strings are written to `stock_movements.reference_type` together with
 * the originating row's id, so any quantity on a shelf can be traced back to the
 * document that put it there — the whole point of keeping a movement ledger.
 */
export const STOCK_REFERENCE_TYPES = {
  product: 'Product',
  purchase: 'Purchase',
  sale: 'Sale',
  purchaseReturn: 'PurchaseReturn',
  saleReturn: 'SaleReturn',
  adjustment: 'ManualAdjustment',
} as const;

export type StockReferenceType = (typeof STOCK_REFERENCE_TYPES)[keyof typeof STOCK_REFERENCE_TYPES];

/** Human-readable labels for the movement types, used by admin screens. */
export const STOCK_MOVEMENT_LABELS: Record<StockMovementType, string> = {
  OPENING_STOCK: 'Opening stock',
  PURCHASE: 'Purchase',
  SALE: 'Sale',
  SALE_RETURN: 'Sales return',
  PURCHASE_RETURN: 'Purchase return',
  ADJUSTMENT_IN: 'Adjustment (increase)',
  ADJUSTMENT_OUT: 'Adjustment (decrease)',
};

/** Default page size for admin list endpoints. */
export const DEFAULT_PAGE_SIZE = 10;
/** Hard ceiling a client may ask for; keeps one request from pulling the whole table. */
export const MAX_PAGE_SIZE = 100;

/**
 * Time budget for the transactions that move stock.
 *
 * A purchase or sale locks its product rows and then issues a lock read, a
 * document write, and a conditional update plus a ledger insert *per line*, so
 * the statement count grows with the document. Prisma's five-second default is
 * sized for a database on the same network; this one is managed and in another
 * region, where a single statement costs tens of milliseconds.
 *
 * This is a ceiling for a legitimate document, not a fix for a slow one — the
 * settings endpoint that motivated this work was fixed by removing statements,
 * not by raising a timeout. `maxWait` is raised alongside it so a request queued
 * briefly behind the pool is not rejected before it has started.
 */
export const STOCK_TRANSACTION_OPTIONS = { maxWait: 10_000, timeout: 20_000 } as const;

/** Rows per page for the public catalogue — kept small so the grid stays fast on mobile. */
export const PUBLIC_PAGE_SIZE = 12;
export const PUBLIC_MAX_PAGE_SIZE = 48;
