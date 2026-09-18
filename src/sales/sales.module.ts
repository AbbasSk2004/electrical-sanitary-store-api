import { Module } from '@nestjs/common';

import { InventoryModule } from '../inventory/inventory.module';
import { SalesController } from './sales.controller';
import { SalesService } from './sales.service';

/**
 * Sales.
 *
 * Imports `InventoryModule` for the stock ledger — the only component allowed to
 * move stock. Exported for the reports module, which needs revenue and COGS
 * totals computed from the same frozen per-line figures the till wrote.
 */
@Module({
  imports: [InventoryModule],
  controllers: [SalesController],
  providers: [SalesService],
  exports: [SalesService],
})
export class SalesModule {}
