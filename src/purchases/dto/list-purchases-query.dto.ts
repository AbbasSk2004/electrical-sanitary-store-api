import { IsISO8601, IsOptional, IsUUID } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination.dto';

export class ListPurchasesQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID('4', { message: 'المورّد غير صالح' })
  supplierId?: string;

  /** Only purchases containing this product — answers "when did I last buy this?". */
  @IsOptional()
  @IsUUID('4', { message: 'المنتج غير صالح' })
  productId?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'تاريخ البداية يجب أن يكون بتنسيق ISO-8601' })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'تاريخ النهاية يجب أن يكون بتنسيق ISO-8601' })
  to?: string;
}

/** Filters for the purchase-returns list; same shape, plus a supplier filter. */
export class ListPurchaseReturnsQueryDto extends PaginationQueryDto {
  @IsOptional()
  @IsUUID('4', { message: 'المورّد غير صالح' })
  supplierId?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'تاريخ البداية يجب أن يكون بتنسيق ISO-8601' })
  from?: string;

  @IsOptional()
  @IsISO8601({ strict: true }, { message: 'تاريخ النهاية يجب أن يكون بتنسيق ISO-8601' })
  to?: string;
}
