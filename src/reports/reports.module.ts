import { Module } from '@nestjs/common';

import { ExpensesModule } from '../expenses/expenses.module';
import { InventoryModule } from '../inventory/inventory.module';
import { ReportsController } from './reports.controller';
import { ReportsService } from './reports.service';

/**
 * Reporting.
 *
 * Composes the expense and inventory services rather than re-querying their
 * tables, so a figure like the inventory value has exactly one definition in the
 * codebase and the dashboard cannot drift from the inventory screen.
 *
 * Everything else is read directly through Prisma: sales, purchases and stock
 * movements are reporting inputs, not another module's private state.
 */
@Module({
  imports: [ExpensesModule, InventoryModule],
  controllers: [ReportsController],
  providers: [ReportsService],
})
export class ReportsModule {}
