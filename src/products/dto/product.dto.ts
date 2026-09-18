import { Transform } from 'class-transformer';
import {
  IsArray,
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  Min,
} from 'class-validator';

import { MoneyField } from '../../common/validators/money.decorator';
import { CountedQuantityField } from '../../common/validators/quantity.decorator';
import { trimOrUndefined } from '../../common/utils/transform.util';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

const toInt = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' && value.trim() !== '' ? Number(value) : value;

export class CreateProductDto {
  @Transform(trim)
  @IsString({ message: 'الاسم يجب أن يكون نصاً' })
  // `@IsNotEmpty` matters as much as `@MaxLength`: a string of spaces is trimmed to
  // nothing by the `Transform` above, and without this a blank product name would
  // be saved happily — and then shown to customers on the storefront.
  @IsNotEmpty({ message: 'الاسم مطلوب' })
  @MaxLength(200, { message: 'الاسم طويل جداً (الحد 200 حرف)' })
  name!: string;

  @IsUUID('4', { message: 'التصنيف غير صالح' })
  categoryId!: string;

  /**
   * Short human reference printed on the WhatsApp enquiry (e.g. `SCH-16A-1P`).
   * Optional, and unrelated to barcodes — this shop does not use them.
   *
   * A blank value is normalised to `undefined` rather than stored as `""`: the column
   * is unique, so two products saved with an empty code would collide on the second
   * save. See `common/utils/transform.util.ts`.
   */
  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(60, { message: 'رمز المنتج طويل جداً (الحد 60 حرف)' })
  sku?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(100, { message: 'العلامة التجارية طويلة جداً (الحد 100 حرف)' })
  brand?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(4000, { message: 'الوصف طويل جداً (الحد 4000 حرف)' })
  description?: string;

  /** Unit of sale shown to customers: piece, metre, box, roll… */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20, { message: 'وحدة البيع طويلة جداً (الحد 20 حرف)' })
  unit?: string;

  /** The cost basis. Used for inventory valuation and for COGS of future sales. */
  @MoneyField({ allowZero: true, scale: 4 })
  costPrice!: string;

  @MoneyField()
  sellingPrice!: string;

  @IsOptional()
  @Transform(toInt)
  @IsInt({ message: 'يجب أن يكون حد إعادة الطلب عدداً صحيحاً' })
  @Min(0, { message: 'الحد الأدنى لحد إعادة الطلب صفر' })
  minimumStock?: number;

  @IsOptional()
  @IsBoolean({ message: 'حالة التفعيل يجب أن تكون صحيحاً أو خاطئاً' })
  isActive?: boolean;

  /**
   * Stock the owner already has on the shelf when the product is first entered.
   *
   * Recorded as an `OPENING_STOCK` movement so the product's history starts from
   * a real event rather than from a bare number, and so the ledger explains the
   * quantity the system reports on day one. `costPrice` is the cost basis of
   * that opening stock.
   */
  @IsOptional()
  @CountedQuantityField()
  openingStockQuantity?: number;
}

export class UpdateProductDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @IsNotEmpty({ message: 'الاسم مطلوب' })
  @MaxLength(200)
  name?: string;

  @IsOptional()
  @IsUUID('4', { message: 'التصنيف غير صالح' })
  categoryId?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(60)
  sku?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(100)
  brand?: string;

  @IsOptional()
  @Transform(trimOrUndefined)
  @IsString()
  @MaxLength(4000)
  description?: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(20)
  unit?: string;

  /**
   * Editing the cost basis is allowed, and deliberately does **not** touch
   * historical sales: every sale line stores the cost that applied at the time
   * (see `SaleItem.unitCostAtSale`). Changing it here affects inventory
   * valuation and the COGS of *future* sales only.
   */
  @IsOptional()
  @MoneyField({ allowZero: true, scale: 4 })
  costPrice?: string;

  @IsOptional()
  @MoneyField()
  sellingPrice?: string;

  @IsOptional()
  @Transform(toInt)
  @IsInt({ message: 'يجب أن يكون حد إعادة الطلب عدداً صحيحاً' })
  @Min(0, { message: 'الحد الأدنى لحد إعادة الطلب صفر' })
  minimumStock?: number;

  @IsOptional()
  @IsBoolean({ message: 'حالة التفعيل يجب أن تكون صحيحاً أو خاطئاً' })
  isActive?: boolean;
}

export class AddProductImageDto {
  @Transform(trim)
  @IsString({ message: 'رابط الصورة يجب أن يكون نصاً' })
  @MaxLength(500, { message: 'رابط الصورة طويل جداً (الحد 500 حرف)' })
  imageUrl!: string;

  /** Cloudinary public id, when the image came from `POST /admin/uploads/image`. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  publicId?: string;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

export class ReorderProductImagesDto {
  @IsArray()
  @IsUUID('4', { each: true, message: 'الصور يجب أن تحتوي على معرّفات صالحة' })
  imageIds!: string[];
}

export class UpdateProductImageDto {
  @IsOptional()
  @Transform(toInt)
  @IsInt()
  @Min(0)
  sortOrder?: number;

  @IsOptional()
  @IsBoolean()
  isPrimary?: boolean;
}

/**
 * Replace the file behind an existing image, keeping its slot.
 *
 * Distinct from delete-then-add because the image keeps its id, its position and
 * its `isPrimary` flag — which is what "replace this picture" means to the owner.
 * The stored asset the replacement supersedes is deleted by the service.
 */
export class ReplaceProductImageDto {
  @Transform(trim)
  @IsString({ message: 'رابط الصورة يجب أن يكون نصاً' })
  @IsNotEmpty({ message: 'رابط الصورة مطلوب' })
  @MaxLength(500, { message: 'رابط الصورة طويل جداً (الحد 500 حرف)' })
  imageUrl!: string;

  /** Cloudinary public id of the replacement; omitted for an external URL. */
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(255)
  publicId?: string;
}
