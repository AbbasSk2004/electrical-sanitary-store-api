import { Module } from '@nestjs/common';

import { UploadsModule } from '../uploads/uploads.module';
import { SettingsController } from './settings.controller';
import { SettingsService } from './settings.service';

/**
 * `SettingsService` is exported because the public module needs
 * `getPublicSettings()`. Note that the public module can only reach the
 * public-safe method — the admin projection is never handed to a public caller.
 *
 * `UploadsModule` is imported for `ImageStorageService`: replacing the logo
 * deletes the superseded Cloudinary asset, through the same storage service the
 * product images use rather than a second Cloudinary client.
 */
@Module({
  imports: [UploadsModule],
  controllers: [SettingsController],
  providers: [SettingsService],
  exports: [SettingsService],
})
export class SettingsModule {}
