/**
 * Sale wire shapes. Money is a decimal string throughout — see
 * `inventory-response.dto.ts`.
 */

export interface SaleLineItem {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  quantity: number;
  unitPrice: string;
  /**
   * The weighted average cost at the moment this line was sold.
   *
   * Exposed because it is what makes the profit report explainable: a later cost
   * change does not move this number, so an old sale still adds up.
   */
  unitCostAtSale: string;
  lineTotal: string;
  cogsLineTotal: string;
  /** `lineTotal - cogsLineTotal` — the margin on this line. */
  grossProfit: string;
}

export interface SaleReturnLineItem {
  id: string;
  productId: string;
  productName: string;
  productSku: string | null;
  productUnit: string;
  quantity: number;
  unitPrice: string;
  unitCostAtSale: string;
  lineTotal: string;
  cogsLineTotal: string;
}

export interface SaleReturnSummary {
  id: string;
  saleId: string | null;
  returnDate: Date;
  totalAmount: string;
  cogsAmount: string;
  reason: string;
  createdAt: Date;
  itemCount: number;
  totalUnits: number;
}

export interface SaleListItem {
  id: string;
  saleDate: Date;
  totalAmount: string;
  notes: string | null;
  createdAt: Date;
  lineCount: number;
  totalUnits: number;
  /** Value already refunded against this sale. */
  returnedAmount: string;
}

export interface SaleDetail extends SaleListItem {
  items: SaleLineItem[];
  returns: SaleReturnSummary[];
  /** Document totals for convenience; also derivable from `items`. */
  totals: {
    revenue: string;
    cogs: string;
    grossProfit: string;
  };
  /** Line-level detail roll-up, used by the till summary after saving. */
  returnTotals: {
    revenue: string;
    cogs: string;
    grossProfit: string;
  };
}

export interface SaleReturnDetail extends SaleReturnSummary {
  items: SaleReturnLineItem[];
}

export interface SaleCreationResult {
  sale: SaleDetail;
  /** Resolved prices and captured costs, so the till can show what it just did. */
  lines: Array<{
    productId: string;
    productName: string;
    quantity: number;
    unitPrice: string;
    unitCostAtSale: string;
    lineTotal: string;
  }>;
}
