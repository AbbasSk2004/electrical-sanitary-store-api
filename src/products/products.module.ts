import { Module } from '@nestjs/common';

import { InventoryModule } from '../inventory/inventory.module';
import { UploadsModule } from '../uploads/uploads.module';
import { ProductsController } from './products.controller';
import { ProductsService } from './products.service';

/**
 * Product catalogue management.
 *
 * Imports `InventoryModule` for the stock ledger (opening stock) and
 * `UploadsModule` so a deleted image also removes its stored asset. Neither of
 * those modules depends on products, so there is no cycle.
 *
 * `ProductsService` is exported for the reports module, which needs the
 * "top selling products" query to stay in one place.
 */
@Module({
  imports: [InventoryModule, UploadsModule],
  controllers: [ProductsController],
  providers: [ProductsService],
  exports: [ProductsService],
})
export class ProductsModule {}
