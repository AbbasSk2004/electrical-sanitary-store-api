import { StockMovementType } from '@prisma/client';
import { IsEnum, IsISO8601, IsOptional, IsUUID } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination.dto';

/**
 * Stock movement history filters.
 *
 * `from`/`to` are full ISO-8601 instants (see `DateRangeQueryDto` for why):
 * the frontend knows the owner's local calendar, the API does not.
 */
export class ListMovementsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID('4')
  productId?: string;

  @IsOptional()
  @IsEnum(StockMovementType, {
    message: `نوع الحركة يجب أن يكون أحد القيم: ${Object.values(StockMovementType).join(', ')}`,
  })
  type?: StockMovementType;

  @IsOptional()
  @IsISO8601({ strict: true })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true })
  to?: string;
}
