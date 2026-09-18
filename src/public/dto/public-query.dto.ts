import { Transform } from 'class-transformer';
import { IsIn, IsInt, IsOptional, IsString, IsUUID, Max, MaxLength, Min } from 'class-validator';

import { PUBLIC_MAX_PAGE_SIZE, PUBLIC_PAGE_SIZE } from '../../common/constants/stock.constants';

export const PUBLIC_PRODUCT_SORTS = ['newest', 'name', 'price_asc', 'price_desc'] as const;
export type PublicProductSort = (typeof PUBLIC_PRODUCT_SORTS)[number];

/**
 * Storefront catalogue query.
 *
 * Pagination is capped tighter than the admin's (48 vs 100) because this endpoint
 * is open to the internet: a larger page size is a cheap way for a scraper to pull
 * the whole catalogue in a few requests.
 */
export class PublicProductQueryDto {
  @IsOptional()
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @MaxLength(120)
  search?: string;

  @IsOptional()
  @IsUUID('4', { message: 'التصنيف غير صالح' })
  categoryId?: string;

  /** Filter by category slug — the storefront's `/categories/:slug` route. */
  @IsOptional()
  @IsString()
  @MaxLength(120)
  categorySlug?: string;

  @IsOptional()
  @IsIn(PUBLIC_PRODUCT_SORTS, {
    message: `الترتيب حسب يجب أن يكون أحد القيم: ${PUBLIC_PRODUCT_SORTS.join(', ')}`,
  })
  sort?: PublicProductSort;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  page: number = 1;

  @IsOptional()
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' && value.trim() !== '' ? Number(value) : value,
  )
  @IsInt()
  @Min(1)
  @Max(PUBLIC_MAX_PAGE_SIZE, { message: `عدد العناصر في الصفحة لا يتجاوز ${PUBLIC_MAX_PAGE_SIZE}` })
  pageSize: number = PUBLIC_PAGE_SIZE;
}
