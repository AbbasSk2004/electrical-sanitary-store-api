/**
 * Expense wire shapes. `amount` is a decimal string — see
 * `inventory-response.dto.ts`.
 */

export interface ExpenseCategoryResponse {
  id: string;
  name: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  /** How many expenses are filed under this category. */
  expenseCount: number;
}

export interface ExpenseResponse {
  id: string;
  expenseCategory: { id: string; name: string } | null;
  amount: string;
  description: string;
  expenseDate: Date;
  createdAt: Date;
  updatedAt: Date;
}

export interface ExpenseCategoryBreakdown {
  categoryId: string;
  categoryName: string;
  total: string;
  count: number;
}
