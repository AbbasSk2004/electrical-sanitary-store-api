import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';

import {
  buildPaginatedResult,
  PaginatedResult,
  paginationSkip,
} from '../common/dto/pagination.dto';
import { money, sumMoney } from '../common/utils/money.util';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateExpenseCategoryDto,
  CreateExpenseDto,
  ListExpensesQueryDto,
  UpdateExpenseCategoryDto,
  UpdateExpenseDto,
} from './dto/expense.dto';
import {
  ExpenseCategoryBreakdown,
  ExpenseCategoryResponse,
  ExpenseResponse,
} from './dto/expense-response.dto';

/**
 * Operating expenses.
 *
 * There is no payment method, no payee and no attachment: every expense in this
 * shop is cash paid on the spot. That is why this module is deliberately the
 * smallest one — a category, an amount, a description and a date, which is
 * everything the profit report needs to subtract.
 *
 * Unlike purchases and sales, an expense **can** be corrected or removed: it has
 * no effect on stock and no downstream document, so a typo'd rent payment is a
 * typo, not a financial event that later figures were derived from. Edits are
 * still stamped with `updatedAt`.
 */
@Injectable()
export class ExpensesService {
  constructor(private readonly prisma: PrismaService) {}

  // ── Expense categories ────────────────────────────────────────────────────

  async createCategory(dto: CreateExpenseCategoryDto): Promise<ExpenseCategoryResponse> {
    const existing = await this.prisma.expenseCategory.findUnique({
      where: { name: dto.name },
      select: { id: true },
    });

    if (existing) {
      throw new ConflictException(`يوجد تصنيف مصاريف بالاسم «${dto.name}» مسبقاً`);
    }

    const category = await this.prisma.expenseCategory.create({
      data: { name: dto.name, isActive: dto.isActive ?? true },
      select: this.categorySelect(),
    });

    return this.toCategoryResponse(category);
  }

  async findCategories(): Promise<ExpenseCategoryResponse[]> {
    const rows = await this.prisma.expenseCategory.findMany({
      select: this.categorySelect(),
      orderBy: { name: 'asc' },
    });

    return rows.map((row) => this.toCategoryResponse(row));
  }

  async updateCategory(
    id: string,
    dto: UpdateExpenseCategoryDto,
  ): Promise<ExpenseCategoryResponse> {
    const existing = await this.prisma.expenseCategory.findUnique({
      where: { id },
      select: { id: true, name: true },
    });

    if (!existing) {
      throw new NotFoundException('تصنيف المصاريف غير موجود');
    }

    if (dto.name && dto.name !== existing.name) {
      const clash = await this.prisma.expenseCategory.findUnique({
        where: { name: dto.name },
        select: { id: true },
      });
      if (clash) {
        throw new ConflictException(`يوجد تصنيف مصاريف بالاسم «${dto.name}» مسبقاً`);
      }
    }

    const category = await this.prisma.expenseCategory.update({
      where: { id },
      data: {
        ...(dto.name === undefined ? {} : { name: dto.name }),
        ...(dto.isActive === undefined ? {} : { isActive: dto.isActive }),
      },
      select: this.categorySelect(),
    });

    return this.toCategoryResponse(category);
  }

  /** Hard-delete a category only while nothing is filed under it. */
  async removeCategory(id: string): Promise<{ deleted: true; id: string }> {
    const category = await this.prisma.expenseCategory.findUnique({
      where: { id },
      select: { id: true, name: true, _count: { select: { expenses: true } } },
    });

    if (!category) {
      throw new NotFoundException('تصنيف المصاريف غير موجود');
    }

    if (category._count.expenses > 0) {
      throw new ConflictException(
        `«${category.name}» مستخدم في ${category._count.expenses} مصروف ولا يمكن حذفه. ` +
          'عطّله بدلاً من ذلك لإخفائه من القيود الجديدة.',
      );
    }

    await this.prisma.expenseCategory.delete({ where: { id } });

    return { deleted: true, id };
  }

  // ── Expenses ──────────────────────────────────────────────────────────────

  async create(dto: CreateExpenseDto): Promise<ExpenseResponse> {
    await this.assertCategoryExists(dto.expenseCategoryId);

    const expense = await this.prisma.expense.create({
      data: {
        expenseCategoryId: dto.expenseCategoryId,
        amount: money(dto.amount),
        description: dto.description,
        expenseDate: new Date(dto.expenseDate),
      },
      select: this.expenseSelect(),
    });

    return this.toExpenseResponse(expense);
  }

  async findAll(query: ListExpensesQueryDto): Promise<PaginatedResult<ExpenseResponse>> {
    const where: Prisma.ExpenseWhereInput = {
      ...(query.expenseCategoryId ? { expenseCategoryId: query.expenseCategoryId } : {}),
      ...(query.search ? { description: { contains: query.search } } : {}),
      ...(query.from || query.to
        ? {
            expenseDate: {
              ...(query.from ? { gte: new Date(query.from) } : {}),
              ...(query.to ? { lte: new Date(query.to) } : {}),
            },
          }
        : {}),
    };

    const [rows, total] = await this.prisma.$transaction([
      this.prisma.expense.findMany({
        where,
        select: this.expenseSelect(),
        orderBy: { expenseDate: 'desc' },
        skip: paginationSkip(query),
        take: query.pageSize,
      }),
      this.prisma.expense.count({ where }),
    ]);

    return buildPaginatedResult(
      rows.map((row) => this.toExpenseResponse(row)),
      total,
      query,
    );
  }

  async findOne(id: string): Promise<ExpenseResponse> {
    const expense = await this.prisma.expense.findUnique({
      where: { id },
      select: this.expenseSelect(),
    });

    if (!expense) {
      throw new NotFoundException('المصروف غير موجود');
    }

    return this.toExpenseResponse(expense);
  }

  async update(id: string, dto: UpdateExpenseDto): Promise<ExpenseResponse> {
    await this.assertExists(id);

    if (dto.expenseCategoryId) {
      await this.assertCategoryExists(dto.expenseCategoryId);
    }

    const expense = await this.prisma.expense.update({
      where: { id },
      data: {
        ...(dto.expenseCategoryId === undefined
          ? {}
          : { expenseCategoryId: dto.expenseCategoryId }),
        ...(dto.amount === undefined ? {} : { amount: money(dto.amount) }),
        ...(dto.description === undefined ? {} : { description: dto.description }),
        ...(dto.expenseDate === undefined ? {} : { expenseDate: new Date(dto.expenseDate) }),
      },
      select: this.expenseSelect(),
    });

    return this.toExpenseResponse(expense);
  }

  async remove(id: string): Promise<{ deleted: true; id: string }> {
    await this.assertExists(id);
    await this.prisma.expense.delete({ where: { id } });

    return { deleted: true, id };
  }

  /**
   * Total spend grouped by category for a date range.
   * Used by the expense report and the dashboard.
   *
   * Grouped in the database rather than in memory: a year of expenses is a few
   * thousand rows, and transferring them just to add them up would be wasteful
   * every time the owner opens the report.
   */
  async getCategoryBreakdown(from?: string, to?: string): Promise<ExpenseCategoryBreakdown[]> {
    const rows = await this.prisma.expense.groupBy({
      by: ['expenseCategoryId'],
      where: this.dateFilter(from, to),
      _sum: { amount: true },
      _count: { _all: true },
    });

    const categories = await this.prisma.expenseCategory.findMany({
      where: { id: { in: rows.map((row) => row.expenseCategoryId) } },
      select: { id: true, name: true },
    });
    const nameById = new Map(categories.map((category) => [category.id, category.name]));

    return rows
      .map((row) => ({
        categoryId: row.expenseCategoryId,
        categoryName: nameById.get(row.expenseCategoryId) ?? 'غير مصنّف',
        total: money(row._sum.amount ?? 0).toFixed(2),
        count: row._count._all,
      }))
      .sort((a, b) => new Prisma.Decimal(b.total).comparedTo(a.total));
  }

  /** Total spend in a range. One aggregate, used by the profit report. */
  async getTotal(from?: string, to?: string): Promise<Prisma.Decimal> {
    const result = await this.prisma.expense.aggregate({
      where: this.dateFilter(from, to),
      _sum: { amount: true },
    });

    return money(result._sum.amount ?? 0);
  }

  private dateFilter(from?: string, to?: string): Prisma.ExpenseWhereInput {
    if (!from && !to) {
      return {};
    }
    return {
      expenseDate: {
        ...(from ? { gte: new Date(from) } : {}),
        ...(to ? { lte: new Date(to) } : {}),
      },
    };
  }

  private async assertExists(id: string): Promise<void> {
    const expense = await this.prisma.expense.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!expense) {
      throw new NotFoundException('المصروف غير موجود');
    }
  }

  private async assertCategoryExists(id: string): Promise<void> {
    const category = await this.prisma.expenseCategory.findUnique({
      where: { id },
      select: { id: true },
    });

    if (!category) {
      throw new BadRequestException('تصنيف المصاريف المحدَّد غير موجود');
    }
  }

  private categorySelect() {
    return {
      id: true,
      name: true,
      isActive: true,
      createdAt: true,
      updatedAt: true,
      _count: { select: { expenses: true } },
    } satisfies Prisma.ExpenseCategorySelect;
  }

  private expenseSelect() {
    return {
      id: true,
      amount: true,
      description: true,
      expenseDate: true,
      createdAt: true,
      updatedAt: true,
      expenseCategory: { select: { id: true, name: true } },
    } satisfies Prisma.ExpenseSelect;
  }

  private toCategoryResponse(category: {
    id: string;
    name: string;
    isActive: boolean;
    createdAt: Date;
    updatedAt: Date;
    _count: { expenses: number };
  }): ExpenseCategoryResponse {
    return {
      id: category.id,
      name: category.name,
      isActive: category.isActive,
      createdAt: category.createdAt,
      updatedAt: category.updatedAt,
      expenseCount: category._count.expenses,
    };
  }

  private toExpenseResponse(expense: {
    id: string;
    amount: Prisma.Decimal;
    description: string;
    expenseDate: Date;
    createdAt: Date;
    updatedAt: Date;
    expenseCategory: { id: string; name: string } | null;
  }): ExpenseResponse {
    return {
      id: expense.id,
      expenseCategory: expense.expenseCategory,
      amount: sumMoney([expense.amount]).toFixed(2),
      description: expense.description,
      expenseDate: expense.expenseDate,
      createdAt: expense.createdAt,
      updatedAt: expense.updatedAt,
    };
  }
}
