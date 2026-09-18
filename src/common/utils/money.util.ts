import { Prisma } from '@prisma/client';

/**
 * Decimal-safe money arithmetic.
 *
 * Every authoritative money calculation in this codebase goes through these
 * helpers.  JavaScript floats must never touch a price, a total, a cost or a
 * profit figure: `0.1 + 0.2 !== 0.3` is not an acceptable property for a
 * system that reports how much money the shop made.
 *
 * Two scales are used on purpose:
 *
 *   MONEY_SCALE (2) — anything the owner sees or pays: selling prices, line
 *                     totals, invoice totals, expense amounts.
 *   COST_SCALE  (4) — the internal cost *basis*: the weighted average cost and
 *                     the cost captured on a sale line.  Rounding an average
 *                     cost to 2 decimals on every purchase leaks value over
 *                     time, so the basis keeps 4 decimals and is rounded to
 *                     cents exactly once, when a line total is produced.
 *
 * Wire format: Prisma serialises `Decimal` to a JSON string, and API responses
 * are built from those values directly — so money crosses the network as
 * `"12.50"`, never as a float that a client could accidentally do maths on.
 */

export type Decimal = Prisma.Decimal;

export const MONEY_SCALE = 2;
export const COST_SCALE = 4;

/** Wrap a raw value in a Decimal without changing its scale. */
export function dec(value: Prisma.Decimal.Value): Prisma.Decimal {
  return new Prisma.Decimal(value);
}

/** Round to cents (2 dp, half-up). Use for every owner-visible amount. */
export function money(value: Prisma.Decimal.Value): Prisma.Decimal {
  return new Prisma.Decimal(value).toDecimalPlaces(MONEY_SCALE, Prisma.Decimal.ROUND_HALF_UP);
}

/**
 * Round to the cost basis scale (4 dp, half-up).
 * Use for weighted average costs and cost-at-sale captures — never for a
 * figure the owner reads off a screen.
 */
export function cost(value: Prisma.Decimal.Value): Prisma.Decimal {
  return new Prisma.Decimal(value).toDecimalPlaces(COST_SCALE, Prisma.Decimal.ROUND_HALF_UP);
}

export function zeroMoney(): Prisma.Decimal {
  return new Prisma.Decimal(0).toDecimalPlaces(MONEY_SCALE);
}

/** `quantity × unitPrice`, rounded once to cents. */
export function lineAmount(quantity: number, unitPrice: Prisma.Decimal.Value): Prisma.Decimal {
  return money(new Prisma.Decimal(quantity).mul(new Prisma.Decimal(unitPrice)));
}

/** Sum a list of decimal values and round the result once to cents. */
export function sumMoney(values: Prisma.Decimal.Value[]): Prisma.Decimal {
  return money(
    values.reduce<Prisma.Decimal>((total, value) => total.add(value), new Prisma.Decimal(0)),
  );
}

export function sumCost(values: Prisma.Decimal.Value[]): Prisma.Decimal {
  return cost(
    values.reduce<Prisma.Decimal>((total, value) => total.add(value), new Prisma.Decimal(0)),
  );
}

export function isNegative(value: Prisma.Decimal.Value): boolean {
  return new Prisma.Decimal(value).isNegative() && !new Prisma.Decimal(value).isZero();
}

export function isPositive(value: Prisma.Decimal.Value): boolean {
  return new Prisma.Decimal(value).greaterThan(0);
}

export function isZero(value: Prisma.Decimal.Value): boolean {
  return new Prisma.Decimal(value).isZero();
}

/** Narrow a Decimal to a JS number. Only for counts and chart labels, never for money. */
export function toNumber(value: Prisma.Decimal.Value): number {
  return new Prisma.Decimal(value).toNumber();
}

/**
 * Weighted average cost after receiving new stock.
 *
 *   newAverage = (currentQuantity × currentAverage + incomingQuantity × incomingUnitCost)
 *                ────────────────────────────────────────────────────────────────────
 *                          currentQuantity + incomingQuantity
 *
 * Edge cases that matter in a real shop:
 *   • On-hand quantity is zero or negative (sold out, or history was corrected):
 *     the previous average describes stock that no longer exists, so the
 *     incoming cost simply becomes the new basis.
 *   • Incoming quantity is zero: there is nothing to average, keep the basis.
 */
export function weightedAverageCost(params: {
  currentQuantity: number;
  currentAverageCost: Prisma.Decimal.Value;
  incomingQuantity: number;
  incomingUnitCost: Prisma.Decimal.Value;
}): Prisma.Decimal {
  const { currentQuantity, currentAverageCost, incomingQuantity, incomingUnitCost } = params;

  const incomingCost = new Prisma.Decimal(incomingUnitCost);
  const existingCost = new Prisma.Decimal(currentAverageCost);

  if (incomingQuantity <= 0) {
    return cost(existingCost);
  }

  if (currentQuantity <= 0) {
    return cost(incomingCost);
  }

  const totalQuantity = currentQuantity + incomingQuantity;
  const totalValue = existingCost.mul(currentQuantity).add(incomingCost.mul(incomingQuantity));

  return cost(totalValue.div(totalQuantity));
}
