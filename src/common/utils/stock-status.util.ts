/** Derived stock state, shared by the inventory and product screens. */
export const STOCK_STATUSES = ['in_stock', 'low_stock', 'out_of_stock'] as const;

export type StockStatusValue = (typeof STOCK_STATUSES)[number];

/**
 * Classify a stock position.
 *
 * The rules, and why they are what they are:
 *   • quantity <= 0                    → `out_of_stock`. Nothing can be sold.
 *   • 0 < quantity <= minimumStock     → `low_stock`. Time to reorder.
 *   • minimumStock == 0                → never "low": a reorder level of zero
 *     means the owner has not set one, and flagging every product as low would
 *     make the warning meaningless.
 *
 * A product at zero is reported as *out of stock*, not as both out and low, so
 * the two counters on the dashboard never double-report the same row.
 */
export function deriveStockStatus(quantity: number, minimumStock: number): StockStatusValue {
  if (quantity <= 0) {
    return 'out_of_stock';
  }
  if (minimumStock > 0 && quantity <= minimumStock) {
    return 'low_stock';
  }
  return 'in_stock';
}
