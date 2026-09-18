import { StockMovementType } from '@prisma/client';

/**
 * Inventory wire shapes.
 *
 * Money is a **decimal string** (`"12.50"`) everywhere in this API, never a JSON
 * number. A number would be read into a float by the client and any arithmetic
 * on it would be approximate — the exact problem the backend's decimal handling
 * exists to prevent. The storefront and the admin both format for display and
 * never compute totals themselves.
 */

export type StockStatusValue = 'in_stock' | 'low_stock' | 'out_of_stock';

export interface StockOverviewItem {
  id: string;
  name: string;
  sku: string | null;
  brand: string | null;
  unit: string;
  category: { id: string; name: string } | null;
  stockQuantity: number;
  minimumStock: number;
  /** Current weighted average cost per unit — internal. */
  costPrice: string;
  sellingPrice: string;
  /** `stockQuantity × costPrice`, rounded to cents. The "capital" figure. */
  inventoryValue: string;
  stockStatus: StockStatusValue;
  isActive: boolean;
}

export interface StockMovementItem {
  id: string;
  type: StockMovementType;
  /** Signed: positive in, negative out. */
  quantity: number;
  quantityAfter: number;
  referenceType: string | null;
  referenceId: string | null;
  reason: string | null;
  createdAt: Date;
  product: {
    id: string;
    name: string;
    sku: string | null;
    unit: string;
  };
}

export interface InventorySummary {
  totalProducts: number;
  totalUnits: number;
  /** Total cost value of stock on hand. Not a selling-price valuation. */
  inventoryValue: string;
  lowStockCount: number;
  outOfStockCount: number;
}

export interface LowStockItem {
  id: string;
  name: string;
  sku: string | null;
  stockQuantity: number;
  minimumStock: number;
  /** How many units are missing to reach the minimum — the size of the problem. */
  shortfall: number;
}

export interface AdjustmentResult {
  productId: string;
  productName: string;
  previousQuantity: number;
  countedQuantity: number;
  /** `countedQuantity - previousQuantity`, signed. */
  difference: number;
  movementId: string;
  movementType: StockMovementType;
  quantityAfter: number;
}
