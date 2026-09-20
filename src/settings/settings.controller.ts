import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';

import { ADMIN_SETTINGS_THROTTLE } from '../common/constants/throttle.constants';
import { ResponseMessage } from '../common/decorators/response-message.decorator';
import { AdminStoreSettings } from './dto/store-settings.dto';
import { UpdateSettingsDto } from './dto/update-settings.dto';
import { SettingsService } from './settings.service';

/**
 * Store settings (admin).
 *
 * Protected by the global `AdminAuthGuard` — there is no `@Public()` here, so the
 * API rejects unauthenticated reads of these values on its own.
 */
@ApiTags('Admin · Settings')
@Controller('admin/settings')
export class SettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @ResponseMessage('Settings loaded')
  @ApiOperation({ summary: 'Read all store settings' })
  findAll(): Promise<AdminStoreSettings> {
    return this.settings.getAdminSettings();
  }

  @Patch()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: ADMIN_SETTINGS_THROTTLE })
  @ResponseMessage('Settings saved successfully')
  @ApiOperation({ summary: 'Update store settings (partial update)' })
  update(@Body() dto: UpdateSettingsDto): Promise<AdminStoreSettings> {
    return this.settings.update(dto);
  }
}
