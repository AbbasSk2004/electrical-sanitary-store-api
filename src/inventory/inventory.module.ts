import { Module } from '@nestjs/common';

import { InventoryController } from './inventory.controller';
import { InventoryService } from './inventory.service';
import { StockLedgerService } from './stock-ledger.service';

/**
 * Inventory and the stock ledger.
 *
 * `StockLedgerService` is the only component allowed to change
 * `products.stock_quantity`, and it is exported so that the products, purchases
 * and sales modules all route their stock movements through the same audited
 * path. `InventoryService` is exported for the reports module, which needs the
 * inventory summary and low-stock list.
 *
 * Note the direction of the dependency: this module does not import products,
 * purchases or sales, so there is no cycle to work around.
 */
@Module({
  controllers: [InventoryController],
  providers: [InventoryService, StockLedgerService],
  exports: [InventoryService, StockLedgerService],
})
export class InventoryModule {}
