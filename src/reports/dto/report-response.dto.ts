import { StockMovementType } from '@prisma/client';

/**
 * Report wire shapes. Money is a decimal string throughout.
 *
 * ## The profit chain
 *
 *   grossSales        Σ sales.totalAmount
 *   − salesReturns    Σ sale_returns.totalAmount
 *   ─────────────────────────────────────────
 *   = netSales
 *   − cogs            Σ sale_items.cogsLineTotal − Σ sale_return_items.cogsLineTotal
 *   ─────────────────────────────────────────
 *   = grossProfit
 *   − expenses        Σ expenses.amount
 *   ─────────────────────────────────────────
 *   = netProfit
 *
 * Every term except `expenses` is read from columns that were written at the time
 * of the transaction. Nothing here is recalculated from current product costs, so
 * changing a price or a cost today cannot alter last month's profit.
 */

export interface DailySeriesPoint {
  /** Local calendar day, `YYYY-MM-DD` in the offset the client supplied. */
  date: string;
  sales: string;
  purchases: string;
  expenses: string;
}

export interface TopSellingProduct {
  productId: string;
  name: string;
  sku: string | null;
  unit: string;
  unitsSold: number;
  revenue: string;
  cogs: string;
  grossProfit: string;
}

export interface ProfitReport {
  period: { from: string | null; to: string | null };
  grossSales: string;
  salesReturns: string;
  netSales: string;
  cogs: string;
  grossProfit: string;
  expenses: string;
  netProfit: string;
  /** Gross margin on net sales, as a percentage string (e.g. `"41.5"`). */
  grossMarginPercent: string;
  /** Net margin on net sales, as a percentage string. */
  netMarginPercent: string;
  saleCount: number;
  returnCount: number;
  unitsSold: number;
  /** `grossProfit / netSales` is meaningless without sales; the UI hides the chart. */
  hasSales: boolean;
}

export interface SalesReport {
  period: { from: string | null; to: string | null };
  saleCount: number;
  grossSales: string;
  returnCount: number;
  salesReturns: string;
  netSales: string;
  unitsSold: number;
  unitsReturned: number;
  cogs: string;
  grossProfit: string;
  averageSaleValue: string;
  daily: Array<{ date: string; sales: string; returns: string }>;
}

export interface PurchaseReport {
  period: { from: string | null; to: string | null };
  purchaseCount: number;
  totalPurchases: string;
  unitsPurchased: number;
  returnCount: number;
  totalReturns: string;
  /** `totalPurchases − totalReturns`. Cash that stayed in the shop's stock. */
  netPurchases: string;
  bySupplier: Array<{
    supplierId: string | null;
    supplierName: string;
    total: string;
    purchaseCount: number;
  }>;
  byProduct: Array<{
    productId: string;
    name: string;
    sku: string | null;
    unit: string;
    unitsPurchased: number;
    total: string;
  }>;
  daily: Array<{ date: string; purchases: string }>;
}

export interface InventoryReport {
  totalProducts: number;
  activeProducts: number;
  inactiveProducts: number;
  totalUnits: number;
  /** Cost value of stock on hand — the shop's working capital in goods. */
  inventoryValue: string;
  /** What the same stock would bring in if it all sold at catalogue price. */
  retailValue: string;
  potentialGrossProfit: string;
  lowStockCount: number;
  outOfStockCount: number;
  lowStock: Array<{
    id: string;
    name: string;
    sku: string | null;
    stockQuantity: number;
    minimumStock: number;
    shortfall: number;
  }>;
  outOfStock: Array<{
    id: string;
    name: string;
    sku: string | null;
    stockQuantity: number;
    minimumStock: number;
  }>;
  movementsByType: Array<{ type: StockMovementType; count: number; units: number }>;
}

export interface ExpenseReport {
  period: { from: string | null; to: string | null };
  totalExpenses: string;
  expenseCount: number;
  byCategory: Array<{
    categoryId: string;
    categoryName: string;
    total: string;
    count: number;
  }>;
  daily: Array<{ date: string; expenses: string }>;
}

export interface RecentSaleRow {
  id: string;
  saleDate: Date;
  totalAmount: string;
  lineCount: number;
  totalUnits: number;
}

export interface RecentPurchaseRow {
  id: string;
  purchaseDate: Date;
  totalAmount: string;
  supplierName: string | null;
  totalUnits: number;
}

export interface RecentExpenseRow {
  id: string;
  expenseDate: Date;
  amount: string;
  description: string;
  categoryName: string | null;
}

export interface DashboardReport {
  period: { from: string; to: string };
  chartPeriod: { from: string; to: string };
  cards: {
    sales: string;
    purchases: string;
    expenses: string;
    cogs: string;
    grossProfit: string;
    netProfit: string;
    saleCount: number;
  };
  inventory: {
    totalProducts: number;
    totalUnits: number;
    inventoryValue: string;
    lowStockCount: number;
    outOfStockCount: number;
  };
  chart: DailySeriesPoint[];
  topProducts: TopSellingProduct[];
  lowStock: Array<{
    id: string;
    name: string;
    sku: string | null;
    stockQuantity: number;
    minimumStock: number;
    shortfall: number;
  }>;
  recentSales: RecentSaleRow[];
  recentPurchases: RecentPurchaseRow[];
  recentExpenses: RecentExpenseRow[];
}
