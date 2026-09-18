import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

import { PaginationQueryDto } from '../../common/dto/pagination.dto';
import { STOCK_STATUSES, StockStatusValue } from '../../common/utils/stock-status.util';

export const PRODUCT_SORT_FIELDS = [
  'name',
  'createdAt',
  'stockQuantity',
  'sellingPrice',
  'costPrice',
] as const;

export type ProductSortField = (typeof PRODUCT_SORT_FIELDS)[number];

const trimString = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const parseBoolean = ({ value }: { value: unknown }): unknown => {
  if (value === 'true') return true;
  if (value === 'false') return false;
  return value;
};

export class ListProductsQueryDto extends PaginationQueryDto {
  /** Matches product name, SKU or brand. */
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsUUID('4', { message: 'التصنيف غير صالح' })
  categoryId?: string;

  @IsOptional()
  @Transform(parseBoolean)
  @IsBoolean({ message: 'حالة التفعيل يجب أن تكون صحيحاً أو خاطئاً' })
  isActive?: boolean;

  @IsOptional()
  @IsIn(STOCK_STATUSES, {
    message: `حالة المخزون يجب أن تكون أحد القيم: ${STOCK_STATUSES.join(', ')}`,
  })
  stockStatus?: StockStatusValue;

  @IsOptional()
  @IsIn(PRODUCT_SORT_FIELDS, {
    message: `الترتيب حسب يجب أن يكون أحد القيم: ${PRODUCT_SORT_FIELDS.join(', ')}`,
  })
  sortBy?: ProductSortField;

  @IsOptional()
  @IsIn(['asc', 'desc'], { message: 'اتجاه الترتيب يجب أن يكون asc أو desc' })
  sortOrder?: 'asc' | 'desc';
}

/** Query for the compact product list used by the sale and purchase line pickers. */
export class ProductOptionsQueryDto {
  @IsOptional()
  @Transform(trimString)
  @IsString()
  @MaxLength(120)
  search?: string;

  /** Include deactivated products. Off by default — they cannot be sold. */
  @IsOptional()
  @Transform(parseBoolean)
  @IsBoolean()
  includeInactive?: boolean;
}
