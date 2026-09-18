import { StockMovementType } from '@prisma/client';

import { StockStatusValue } from '../../common/utils/stock-status.util';

/** A product as it appears in an admin list or table. */
export interface ProductListItem {
  id: string;
  name: string;
  slug: string;
  sku: string | null;
  brand: string | null;
  unit: string;
  isActive: boolean;
  category: { id: string; name: string } | null;
  /** Decimal strings — see the note in `inventory-response.dto.ts`. */
  costPrice: string;
  sellingPrice: string;
  stockQuantity: number;
  minimumStock: number;
  stockStatus: StockStatusValue;
  primaryImageUrl: string | null;
  /**
   * True when the product appears on a purchase, sale or return.
   *
   * Drives the UI's delete-vs-deactivate choice. Stock movements alone do not
   * count: a mistyped product that was only ever given opening stock has no
   * financial history worth preserving.
   */
  hasTransactions: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductImageItem {
  id: string;
  imageUrl: string;
  publicId: string | null;
  sortOrder: number;
  isPrimary: boolean;
}

export interface ProductDetail extends ProductListItem {
  description: string | null;
  images: ProductImageItem[];
}

/**
 * Compact product shape for the sale and purchase line pickers.
 *
 * Deliberately includes `costPrice` and `stockQuantity` — this is an admin-only
 * endpoint, and the person entering a sale needs to see what is on the shelf.
 */
export interface ProductOption {
  id: string;
  name: string;
  sku: string | null;
  unit: string;
  costPrice: string;
  sellingPrice: string;
  stockQuantity: number;
  isActive: boolean;
}

export interface OpeningStockSummary {
  quantity: number;
  movementType: StockMovementType;
  quantityAfter: number;
}
