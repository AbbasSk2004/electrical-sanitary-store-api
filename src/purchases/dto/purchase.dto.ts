import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';

import { MoneyField } from '../../common/validators/money.decorator';
import { QuantityField } from '../../common/validators/quantity.decorator';

const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

/**
 * One purchase line.
 *
 * Note what is **not** sent: a line total and a purchase total. The client sends
 * quantity and unit cost; the server multiplies. A total supplied by a browser is
 * a number the server has not verified, and this system treats the browser as a
 * presentation layer, not a source of financial truth.
 */
export class PurchaseItemDto {
  @IsUUID('4', { message: 'المنتج غير صالح' })
  productId!: string;

  @QuantityField()
  quantity!: number;

  /**
   * Unit cost for this delivery, at 4 decimal places.
   *
   * More precision than the 2 decimals a supplier invoice shows, because a
   * supplier's monthly statement can be spread across a bulk quantity — and
   * because this value feeds the weighted average cost, where rounding early
   * leaks value over many purchases.
   */
  @MoneyField({ allowZero: true, scale: 4 })
  unitCost!: string;
}

export class CreatePurchaseDto {
  @IsUUID('4', { message: 'المورّد غير صالح' })
  supplierId!: string;

  @IsISO8601(
    { strict: true },
    { message: 'تاريخ الشراء يجب أن يكون بتنسيق ISO-8601، مثل 2026-09-16T09:00:00.000Z' },
  )
  purchaseDate!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000, { message: 'الملاحظات طويلة جداً (الحد 1000 حرف)' })
  notes?: string;

  @IsArray({ message: 'البنود يجب أن تكون قائمة' })
  @ArrayMinSize(1, { message: 'يجب أن تحتوي عملية الشراء على بند واحد على الأقل' })
  // Bounded so a malformed or hostile body cannot ask the server to open
  // thousands of rows in one transaction.
  @ArrayMaxSize(200, { message: 'لا يمكن أن تحتوي عملية الشراء على أكثر من 200 بند' })
  @ValidateNested({ each: true })
  @Type(() => PurchaseItemDto)
  items!: PurchaseItemDto[];
}

export class PurchaseReturnItemDto {
  @IsUUID('4', { message: 'المنتج غير صالح' })
  productId!: string;

  /** May not exceed what was purchased minus what has already been returned. */
  @QuantityField()
  quantity!: number;
}

/**
 * Return goods to a supplier.
 *
 * The unit cost is deliberately absent: a return reverses the cost that was
 * actually paid on that purchase line, not a number typed in now. Letting the
 * caller supply it would allow a return to invent inventory value.
 */
export class CreatePurchaseReturnDto {
  @IsISO8601({ strict: true }, { message: 'تاريخ الإرجاع يجب أن يكون بتنسيق ISO-8601' })
  returnDate!: string;

  @Transform(trim)
  @IsString({ message: 'السبب يجب أن يكون نصاً' })
  @MinLength(3, { message: 'السبب قصير جداً (الحد الأدنى 3 حرف)' })
  @MaxLength(300, { message: 'السبب طويل جداً (الحد 300 حرف)' })
  reason!: string;

  @IsArray({ message: 'البنود يجب أن تكون قائمة' })
  @ArrayMinSize(1, { message: 'يجب أن تحتوي عملية الإرجاع على بند واحد على الأقل' })
  @ArrayMaxSize(200)
  @ValidateNested({ each: true })
  @Type(() => PurchaseReturnItemDto)
  items!: PurchaseReturnItemDto[];
}
