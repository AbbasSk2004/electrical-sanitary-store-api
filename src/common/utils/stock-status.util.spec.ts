import { deriveStockStatus } from './stock-status.util';

/**
 * The low/out-of-stock classification drives the dashboard counters, the inventory
 * filter and the storefront badge, so the boundary cases are worth pinning down —
 * in particular that a product at zero is reported once, as out of stock, and never
 * double-counted as also "low".
 */
describe('deriveStockStatus', () => {
  it('reports a positive quantity above the minimum as in stock', () => {
    expect(deriveStockStatus(50, 10)).toBe('in_stock');
    expect(deriveStockStatus(11, 10)).toBe('in_stock');
  });

  it('reports a quantity at or below the minimum as low stock', () => {
    expect(deriveStockStatus(10, 10)).toBe('low_stock');
    expect(deriveStockStatus(4, 10)).toBe('low_stock');
  });

  it('reports zero and negative quantities as out of stock', () => {
    expect(deriveStockStatus(0, 10)).toBe('out_of_stock');
    expect(deriveStockStatus(0, 0)).toBe('out_of_stock');
    expect(deriveStockStatus(-3, 10)).toBe('out_of_stock');
  });

  it('never reports a product as both out of stock and low stock', () => {
    for (const quantity of [-1, 0, 1, 5, 10, 11]) {
      const status = deriveStockStatus(quantity, 10);
      expect(['in_stock', 'low_stock', 'out_of_stock']).toContain(status);
    }
    expect(deriveStockStatus(0, 10)).not.toBe('low_stock');
  });

  it('treats a reorder level of zero as "no level set" rather than "always low"', () => {
    // Otherwise every product without an explicit minimum would be flagged, and
    // the warning would stop meaning anything.
    expect(deriveStockStatus(1, 0)).toBe('in_stock');
    expect(deriveStockStatus(1000, 0)).toBe('in_stock');
  });
});
