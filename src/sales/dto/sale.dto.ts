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

export class SaleItemDto {
  @IsUUID('4', { message: 'المنتج غير صالح' })
  productId!: string;

  @QuantityField()
  quantity!: number;

  /**
   * Selling price for this line.
   *
   * Optional: when omitted the product's current selling price is used. Sending it
   * lets the owner give a discount or quote a special price on the spot, which is
   * routine in a shop. It is validated for shape and positivity here and recorded
   * verbatim — the *price* is a business decision, the *totals* are ours to
   * compute.
   *
   * The cost of the goods is never sent by the client. It is read from the locked
   * product row and stored on the line, so a browser cannot influence reported
   * profit.
   */
  @IsOptional()
  @MoneyField({ allowZero: true })
  unitPrice?: string;
}

export class CreateSaleDto {
  @IsISO8601(
    { strict: true },
    { message: 'تاريخ البيع يجب أن يكون بتنسيق ISO-8601، مثل 2026-09-16T09:00:00.000Z' },
  )
  saleDate!: string;

  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(1000, { message: 'الملاحظات طويلة جداً (الحد 1000 حرف)' })
  notes?: string;

  @IsArray({ message: 'البنود يجب أن تكون قائمة' })
  @ArrayMinSize(1, { message: 'يجب أن تحتوي عملية البيع على بند واحد على الأقل' })
  @ArrayMaxSize(200, { message: 'لا يمكن أن تحتوي عملية البيع على أكثر من 200 بند' })
  @ValidateNested({ each: true })
  @Type(() => SaleItemDto)
  items!: SaleItemDto[];
}

export class SaleReturnItemDto {
  @IsUUID('4', { message: 'المنتج غير صالح' })
  productId!: string;

  /** May not exceed what was sold minus what has already come back. */
  @QuantityField()
  quantity!: number;
}

/**
 * A customer returning goods.
 *
 * Neither the price nor the cost is sent: both are taken from the original sale
 * line, so the reversal exactly matches what was booked. Refunding at a price the
 * caller invents would let a return manufacture or destroy reported revenue.
 */
export class CreateSaleReturnDto {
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
  @Type(() => SaleReturnItemDto)
  items!: SaleReturnItemDto[];
}
