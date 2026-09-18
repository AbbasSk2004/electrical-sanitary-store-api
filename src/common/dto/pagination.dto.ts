import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';

import { DEFAULT_PAGE_SIZE, MAX_PAGE_SIZE } from '../constants/stock.constants';

/**
 * Shared pagination query parameters.
 *
 * Every admin collection that can grow without bound uses this DTO — no endpoint
 * is allowed to return "everything".  Invalid values (0, -1, 3.5, `abc`) are
 * rejected by the global validation pipe rather than silently coerced.
 */
export class PaginationQueryDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'يجب أن يكون رقم الصفحة عدداً صحيحاً' })
  @Min(1, { message: 'يجب أن يكون رقم الصفحة 1 على الأقل' })
  page: number = 1;

  @IsOptional()
  @Type(() => Number)
  @IsInt({ message: 'يجب أن يكون عدد العناصر في الصفحة عدداً صحيحاً' })
  @Min(1, { message: 'يجب أن يكون عدد العناصر في الصفحة 1 على الأقل' })
  @Max(MAX_PAGE_SIZE, { message: `عدد العناصر في الصفحة لا يتجاوز ${MAX_PAGE_SIZE}` })
  pageSize: number = DEFAULT_PAGE_SIZE;
}

export interface PaginationMeta {
  page: number;
  pageSize: number;
  total: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface PaginatedResult<T> {
  items: T[];
  meta: PaginationMeta;
}

export function paginationSkip(query: { page: number; pageSize: number }): number {
  return (query.page - 1) * query.pageSize;
}

export function buildPaginatedResult<T>(
  items: T[],
  total: number,
  query: { page: number; pageSize: number },
): PaginatedResult<T> {
  const totalPages = total === 0 ? 0 : Math.ceil(total / query.pageSize);

  return {
    items,
    meta: {
      page: query.page,
      pageSize: query.pageSize,
      total,
      totalPages,
      hasNextPage: query.page < totalPages,
      hasPreviousPage: query.page > 1,
    },
  };
}
