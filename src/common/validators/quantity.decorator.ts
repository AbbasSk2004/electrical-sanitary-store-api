import { Transform } from 'class-transformer';
import { IsInt, Min } from 'class-validator';

/**
 * Normalise an incoming numeric field.
 *
 * JSON bodies deliver numbers, HTML inputs deliver strings. Both `2` and `"2"`
 * mean two units; `"2.5"` becomes the number 2.5 so that `@IsInt` can reject it
 * rather than silently truncating it.
 */
function toNumberOrOriginal(value: unknown): unknown {
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? value : parsed;
  }
  return value;
}

/**
 * Quantity for stock-affecting documents: a whole number, at least 1.
 *
 * Stock moves in whole units — this shop does not sell half a circuit breaker —
 * so `0`, `-3`, `2.5`, `NaN` and `"many"` are all rejected before they can reach
 * a transaction.
 */
export function QuantityField(): PropertyDecorator {
  return (target: object, propertyName: string | symbol): void => {
    Transform(({ value }: { value: unknown }) => toNumberOrOriginal(value))(target, propertyName);
    IsInt({ message: '$property must be a whole number' })(target, propertyName);
    Min(1, { message: '$property must be at least 1' })(target, propertyName);
  };
}

/**
 * A counted quantity for a stock adjustment: a whole number, zero or more.
 *
 * Zero is meaningful here — "the shelf is empty" is a valid physical count and
 * results in a negative adjustment. Negative input is not: you cannot count
 * minus three items, and accepting it would make the intent ambiguous.
 */
export function CountedQuantityField(): PropertyDecorator {
  return (target: object, propertyName: string | symbol): void => {
    Transform(({ value }: { value: unknown }) => toNumberOrOriginal(value))(target, propertyName);
    IsInt({ message: '$property must be a whole number' })(target, propertyName);
    Min(0, { message: '$property must be zero or more' })(target, propertyName);
  };
}
