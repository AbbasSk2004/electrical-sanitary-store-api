import { Transform } from 'class-transformer';
import { IsString, IsUUID, MaxLength, MinLength } from 'class-validator';

import { CountedQuantityField } from '../../common/validators/quantity.decorator';

/**
 * A physical stock count.
 *
 * The owner enters **what they actually counted**, not a delta. That is how a
 * stock count is performed in a shop — you look at the shelf and type the
 * number — and it means the adjustment is derived from two facts (system stock,
 * counted stock) rather than from arithmetic the user did in their head.
 * Entering "-5" as a delta would silently mean something different depending on
 * what the system thought it had.
 */
export class CreateAdjustmentDto {
  @IsUUID('4', { message: 'المنتج غير صالح' })
  productId!: string;

  /** The quantity physically present on the shelf. Zero is a valid count. */
  @CountedQuantityField()
  countedQuantity!: number;

  /**
   * Why stock is being corrected. Required: an unexplained adjustment is
   * indistinguishable from a mistake, and this text is what makes the movement
   * ledger readable a year from now.
   */
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString({ message: 'السبب يجب أن يكون نصاً' })
  @MinLength(3, { message: 'السبب قصير جداً (الحد الأدنى 3 حرف)' })
  @MaxLength(300, { message: 'السبب طويل جداً (الحد 300 حرف)' })
  reason!: string;
}
