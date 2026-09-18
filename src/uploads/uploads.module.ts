import { Module } from '@nestjs/common';

import { ImageStorageService } from './image-storage.service';
import { UploadsController } from './uploads.controller';

/**
 * Image storage.
 *
 * `ImageStorageService` is exported so the products module can delete a
 * Cloudinary asset when its image row is removed — otherwise replacing a product
 * photo would slowly fill the provider account with orphans.
 */
@Module({
  controllers: [UploadsController],
  providers: [ImageStorageService],
  exports: [ImageStorageService],
})
export class UploadsModule {}
