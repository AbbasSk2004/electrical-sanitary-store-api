import { IsISO8601, IsOptional, IsUUID } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination.dto';

export class ListSalesQueryDto extends PaginationQueryDto {
  /** Only sales containing this product. */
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

export class ListSaleReturnsQueryDto extends PaginationQueryDto {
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
