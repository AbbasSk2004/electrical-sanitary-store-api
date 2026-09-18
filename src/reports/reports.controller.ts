import { Controller, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { DashboardQueryDto, OptionalReportPeriodDto } from './dto/report-query.dto';
import {
  DashboardReport,
  ExpenseReport,
  InventoryReport,
  ProfitReport,
  PurchaseReport,
  SalesReport,
} from './dto/report-response.dto';
import { ReportsService } from './reports.service';

/**
 * Reports (admin).
 *
 * Read-only. Every figure comes from the same service that wrote it, and every
 * range is supplied by the client as explicit instants — the API never guesses
 * what "this month" means, because it does not know the owner's timezone.
 *
 * All endpoints are protected by the global `AdminAuthGuard`: financial data is
 * the most sensitive thing in this system and none of it is reachable publicly.
 */
@ApiTags('Admin · Reports')
@Controller('admin/reports')
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get('dashboard')
  @ResponseMessage('Dashboard loaded')
  @ApiOperation({
    summary: 'Dashboard: period cards, stock summary, trend chart, top sellers, recent activity',
  })
  getDashboard(@Query() query: DashboardQueryDto): Promise<DashboardReport> {
    return this.reports.getDashboard(query);
  }

  @Get('profit')
  @ResponseMessage('Profit report loaded')
  @ApiOperation({
    summary:
      'Profit: gross sales − returns = net sales, − COGS = gross profit, − expenses = net profit',
  })
  getProfit(@Query() query: OptionalReportPeriodDto): Promise<ProfitReport> {
    return this.reports.getProfitReport(query);
  }

  @Get('sales')
  @ResponseMessage('Sales report loaded')
  @ApiOperation({ summary: 'Sales: totals, returns, units sold and a daily breakdown' })
  getSales(@Query() query: OptionalReportPeriodDto): Promise<SalesReport> {
    return this.reports.getSalesReport(query);
  }

  @Get('purchases')
  @ResponseMessage('Purchase report loaded')
  @ApiOperation({ summary: 'Purchases: totals, returns, supplier and product breakdowns' })
  getPurchases(@Query() query: OptionalReportPeriodDto): Promise<PurchaseReport> {
    return this.reports.getPurchaseReport(query);
  }

  @Get('inventory')
  @ResponseMessage('Inventory report loaded')
  @ApiOperation({
    summary: 'Inventory: units, cost and retail value, low/out of stock, movements by type',
  })
  getInventory(@Query() query: OptionalReportPeriodDto): Promise<InventoryReport> {
    return this.reports.getInventoryReport(query);
  }

  @Get('expenses')
  @ResponseMessage('Expense report loaded')
  @ApiOperation({ summary: 'Expenses: total, by category and a daily breakdown' })
  getExpenses(@Query() query: OptionalReportPeriodDto): Promise<ExpenseReport> {
    return this.reports.getExpenseReport(query);
  }
}
