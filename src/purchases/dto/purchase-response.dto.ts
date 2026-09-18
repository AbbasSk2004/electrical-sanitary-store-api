/**
 * Purchase wire shapes. Money is always a decimal string — see
 * `inventory-response.dto.ts` for the rationale.
 */

export interface PurchaseLineItem {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  quantity: number;
  /** Cost per unit as paid, 4 decimal places. */
  unitCost: string;
  lineTotal: string;
}

export interface PurchaseReturnLineItem {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  quantity: number;
  unitCost: string;
  lineTotal: string;
}

export interface PurchaseReturnSummary {
  id: string;
  purchaseId: string | null;
  supplier: { id: string; name: string } | null;
  returnDate: Date;
  totalAmount: string;
  reason: string;
  createdAt: Date;
  itemCount: number;
  totalUnits: number;
}

export interface PurchaseListItem {
  id: string;
  supplier: { id: string; name: string } | null;
  purchaseDate: Date;
  totalAmount: string;
  notes: string | null;
  createdAt: Date;
  /** Number of distinct lines. */
  lineCount: number;
  totalUnits: number;
  /** Value already sent back to the supplier against this purchase. */
  returnedAmount: string;
}

export interface PurchaseDetail extends PurchaseListItem {
  items: PurchaseLineItem[];
  returns: PurchaseReturnSummary[];
}

export interface PurchaseReturnDetail extends PurchaseReturnSummary {
  items: PurchaseReturnLineItem[];
}

/** Outcome of creating a purchase: the document plus the costing it produced. */
export interface PurchaseCreationResult {
  purchase: PurchaseDetail;
  /** Weighted average cost movement, so the UI can explain what changed. */
  costUpdates: Array<{
    productId: string;
    productName: string;
    previousCost: string;
    newCost: string;
    quantityAdded: number;
  }>;
}
