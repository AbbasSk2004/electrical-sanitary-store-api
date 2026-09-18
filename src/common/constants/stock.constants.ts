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

/** Rows per page for the public catalogue — kept small so the grid stays fast on mobile. */
export const PUBLIC_PAGE_SIZE = 12;
export const PUBLIC_MAX_PAGE_SIZE = 48;
