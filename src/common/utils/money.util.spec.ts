import { cost, lineAmount, money, sumMoney, toNumber, weightedAverageCost } from './money.util';

/**
 * These are the calculations that produce the shop's reported profit, so they get
 * the most exhaustive tests in the suite — including the cases a shop actually
 * hits (a fully sold-out product being restocked, rounding across many purchases)
 * rather than only the textbook example.
 */
describe('money utilities', () => {
  describe('weightedAverageCost', () => {
    it('averages existing and incoming stock', () => {
      // 100 × 5.00 = 500, 100 × 7.00 = 700, 1200 over 200 units ⇒ 6.00
      const result = weightedAverageCost({
        currentQuantity: 100,
        currentAverageCost: '5.00',
        incomingQuantity: 100,
        incomingUnitCost: '7.00',
      });

      expect(result.toFixed(4)).toBe('6.0000');
    });

    it('weights by quantity, not by an unweighted mean', () => {
      // 10 × 4.00 = 40, 90 × 6.00 = 540, 580 over 100 ⇒ 5.80 (not 5.00)
      const result = weightedAverageCost({
        currentQuantity: 10,
        currentAverageCost: '4.00',
        incomingQuantity: 90,
        incomingUnitCost: '6.00',
      });

      expect(result.toFixed(4)).toBe('5.8000');
    });

    it('adopts the incoming cost when there is no stock on hand', () => {
      // The old average describes stock that no longer exists, so it must not be
      // blended in — otherwise selling out and restocking would corrupt the cost.
      const result = weightedAverageCost({
        currentQuantity: 0,
        currentAverageCost: '3.00',
        incomingQuantity: 50,
        incomingUnitCost: '9.00',
      });

      expect(result.toFixed(4)).toBe('9.0000');
    });

    it('adopts the incoming cost when the on-hand quantity is negative', () => {
      const result = weightedAverageCost({
        currentQuantity: -5,
        currentAverageCost: '3.00',
        incomingQuantity: 50,
        incomingUnitCost: '9.00',
      });

      expect(result.toFixed(4)).toBe('9.0000');
    });

    it('keeps the current cost when nothing is arriving', () => {
      const result = weightedAverageCost({
        currentQuantity: 40,
        currentAverageCost: '5.25',
        incomingQuantity: 0,
        incomingUnitCost: '99.00',
      });

      expect(result.toFixed(4)).toBe('5.2500');
    });

    it('produces the documented result for the seed scenario', () => {
      // 120 × 4.25 + 100 × 4.40 = 950 over 220 ⇒ 4.3182 (4 dp, half-up)
      const result = weightedAverageCost({
        currentQuantity: 120,
        currentAverageCost: '4.2500',
        incomingQuantity: 100,
        incomingUnitCost: '4.4000',
      });

      expect(result.toString()).toBe('4.3182');
    });

    it('keeps the cost basis stable across many small purchases', () => {
      // 1000 units at 1.00, then ten deliveries of 33 units at 2.00.
      // Rounding the basis to cents at each step would visibly drift; keeping four
      // decimals must not.
      let quantity = 1000;
      let basis = cost('1.00');

      for (let i = 0; i < 10; i += 1) {
        basis = weightedAverageCost({
          currentQuantity: quantity,
          currentAverageCost: basis,
          incomingQuantity: 33,
          incomingUnitCost: '2.00',
        });
        quantity += 33;
      }

      // Exact: (1000×1.00 + 330×2.00) / 1330 = 1660/1330
      const exact = (1000 * 1 + 330 * 2) / 1330;
      expect(Number(basis.toString())).toBeCloseTo(exact, 3);
    });
  });

  describe('rounding', () => {
    it('rounds owner-visible amounts to cents, half up', () => {
      expect(money('1.005').toFixed(2)).toBe('1.01');
      expect(money('2.344').toFixed(2)).toBe('2.34');
      expect(money('2.345').toFixed(2)).toBe('2.35');
      expect(money(0).toFixed(2)).toBe('0.00');
    });

    it('keeps four decimals on the internal cost basis', () => {
      expect(cost('1.234567').toFixed(4)).toBe('1.2346');
      expect(cost('0.000049').toFixed(4)).toBe('0.0000');
    });
  });

  describe('lineAmount', () => {
    it('multiplies quantity by unit price and rounds once to cents', () => {
      expect(lineAmount(3, '1.99').toFixed(2)).toBe('5.97');
      expect(lineAmount(7, '0.3333').toFixed(2)).toBe('2.33');
      expect(lineAmount(0, '9.99').toFixed(2)).toBe('0.00');
    });

    it('does not inherit binary floating-point error', () => {
      // 0.1 + 0.2 !== 0.3 in IEEE-754 floats; with decimals it must be exact.
      expect(lineAmount(3, '0.1').toFixed(2)).toBe('0.30');
      expect(sumMoney(['0.1', '0.2']).toFixed(2)).toBe('0.30');
    });
  });

  describe('sumMoney', () => {
    it('adds without accumulating error', () => {
      const values = Array.from({ length: 100 }, () => '0.01');
      expect(sumMoney(values).toFixed(2)).toBe('1.00');
    });

    it('returns zero for an empty list', () => {
      expect(sumMoney([]).toFixed(2)).toBe('0.00');
    });

    it('sums a realistic set of sale lines exactly', () => {
      // 6 × 7.50 + 2 × 55.00 = 45.00 + 110.00
      expect(sumMoney([lineAmount(6, '7.50'), lineAmount(2, '55.00')]).toFixed(2)).toBe('155.00');
    });
  });

  describe('toNumber', () => {
    it('narrows to a JS number for display purposes', () => {
      expect(toNumber('12.34')).toBe(12.34);
      expect(toNumber(0)).toBe(0);
    });
  });
});
