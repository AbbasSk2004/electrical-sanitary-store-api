import { Module } from '@nestjs/common';

import { InventoryModule } from '../inventory/inventory.module';
import { SuppliersModule } from '../suppliers/suppliers.module';
import { PurchasesController } from './purchases.controller';
import { PurchasesService } from './purchases.service';

/**
 * Purchasing.
 *
 * Imports `InventoryModule` for the stock ledger and `SuppliersModule` to check
 * that a supplier exists inside the purchase transaction. Exported for the
 * reports module, which needs purchase totals and supplier breakdowns.
 */
@Module({
  imports: [InventoryModule, SuppliersModule],
  controllers: [PurchasesController],
  providers: [PurchasesService],
  exports: [PurchasesService],
})
export class PurchasesModule {}
