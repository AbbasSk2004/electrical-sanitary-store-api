import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';

import { Public } from '../../common/decorators/public.decorator';
import { ResponseMessage } from '../../common/decorators/response-message.decorator';
import { PublicStoreSettings } from '../../settings/dto/store-settings.dto';
import { SettingsService } from '../../settings/settings.service';

/**
 * Public store settings.
 *
 * The controller calls `SettingsService.getPublicSettings()` and nothing else.
 * That method builds its result from an allow-list of keys, so a private setting
 * (the default reorder level, for example) is never even read into memory on this
 * path. The alternative — a deny-list that strips fields from the full object —
 * leaks the day someone adds a private setting and forgets to add it to the list.
 */
@ApiTags('Public · Settings')
@Controller('public/settings')
export class PublicSettingsController {
  constructor(private readonly settings: SettingsService) {}

  @Get()
  @Public()
  @ResponseMessage('Public settings loaded')
  @ApiOperation({
    summary: 'Storefront settings: name, contact details, WhatsApp number, currency',
  })
  findPublic(): Promise<PublicStoreSettings> {
    return this.settings.getPublicSettings();
  }
}
