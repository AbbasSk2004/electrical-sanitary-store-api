import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { PaginatedResult } from '../common/dto/pagination.dto';
import {
  CreateExpenseCategoryDto,
  CreateExpenseDto,
  ListExpensesQueryDto,
  UpdateExpenseCategoryDto,
  UpdateExpenseDto,
} from './dto/expense.dto';
import { ExpenseCategoryResponse, ExpenseResponse } from './dto/expense-response.dto';
import { ExpensesService } from './expenses.service';

@ApiTags('Admin · Expenses')
@Controller('admin/expenses')
export class ExpensesController {
  constructor(private readonly expenses: ExpensesService) {}

  @Get()
  @ResponseMessage('Expenses loaded')
  @ApiOperation({ summary: 'List expenses with category, date and text filters' })
  findAll(@Query() query: ListExpensesQueryDto): Promise<PaginatedResult<ExpenseResponse>> {
    return this.expenses.findAll(query);
  }

  @Get('categories')
  @ResponseMessage('Expense categories loaded')
  @ApiOperation({ summary: 'List expense categories' })
  findCategories(): Promise<ExpenseCategoryResponse[]> {
    return this.expenses.findCategories();
  }

  @Post('categories')
  @ResponseMessage('Expense category created successfully')
  @ApiOperation({ summary: 'Create an expense category' })
  createCategory(@Body() dto: CreateExpenseCategoryDto): Promise<ExpenseCategoryResponse> {
    return this.expenses.createCategory(dto);
  }

  @Patch('categories/:categoryId')
  @ResponseMessage('Expense category updated successfully')
  @ApiOperation({ summary: 'Update an expense category' })
  updateCategory(
    @Param('categoryId', ParseUUIDPipe) categoryId: string,
    @Body() dto: UpdateExpenseCategoryDto,
  ): Promise<ExpenseCategoryResponse> {
    return this.expenses.updateCategory(categoryId, dto);
  }

  @Delete('categories/:categoryId')
  @ResponseMessage('Expense category deleted successfully')
  @ApiOperation({ summary: 'Delete an expense category that has no expenses' })
  removeCategory(
    @Param('categoryId', ParseUUIDPipe) categoryId: string,
  ): Promise<{ deleted: true; id: string }> {
    return this.expenses.removeCategory(categoryId);
  }

  @Get(':id')
  @ResponseMessage('Expense loaded')
  @ApiOperation({ summary: 'Read one expense' })
  findOne(@Param('id', ParseUUIDPipe) id: string): Promise<ExpenseResponse> {
    return this.expenses.findOne(id);
  }

  @Post()
  @ResponseMessage('Expense recorded successfully')
  @ApiOperation({ summary: 'Record an expense' })
  create(@Body() dto: CreateExpenseDto): Promise<ExpenseResponse> {
    return this.expenses.create(dto);
  }

  @Patch(':id')
  @ResponseMessage('Expense updated successfully')
  @ApiOperation({ summary: 'Correct an expense' })
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateExpenseDto,
  ): Promise<ExpenseResponse> {
    return this.expenses.update(id, dto);
  }

  @Delete(':id')
  @ResponseMessage('Expense deleted successfully')
  @ApiOperation({ summary: 'Delete an expense' })
  remove(@Param('id', ParseUUIDPipe) id: string): Promise<{ deleted: true; id: string }> {
    return this.expenses.remove(id);
  }
}
