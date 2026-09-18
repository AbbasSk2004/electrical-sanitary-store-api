import { Module } from '@nestjs/common';

import { SuppliersController } from './suppliers.controller';
import { SuppliersService } from './suppliers.service';

/** Exported so the purchases module can validate a supplier inside its transaction. */
@Module({
  controllers: [SuppliersController],
  providers: [SuppliersService],
  exports: [SuppliersService],
})
export class SuppliersModule {}
