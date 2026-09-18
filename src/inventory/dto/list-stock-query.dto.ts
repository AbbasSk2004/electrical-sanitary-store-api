import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { STOCK_STATUSES, StockStatusValue } from '../../common/utils/stock-status.util';

export class ListStockQueryDto extends PaginationQueryDto {
  /** Matches product name, SKU or brand. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsUUID('4', { message: 'التصنيف غير صالح' })
  categoryId?: string;

  @IsOptional()
  @IsIn(STOCK_STATUSES, {
    message: `حالة المخزون يجب أن تكون أحد القيم: ${STOCK_STATUSES.join(', ')}`,
  })
  stockStatus?: StockStatusValue;

  /** Include deactivated products. Off by default — they cannot be sold. */
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => {
    if (value === 'true') return true;
    if (value === 'false') return false;
    return value;
  })
  @IsBoolean()
  includeInactive?: boolean;
}
