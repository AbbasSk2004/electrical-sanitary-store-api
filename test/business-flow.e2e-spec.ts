import { createHarness, Harness, Session, signIn, write } from './harness';

/**
 * The money-and-stock chain, end to end against a real database.
 *
 * This is the test that matters most in the whole suite. It walks the same path a
 * shop does — stock arrives, stock leaves, costs move, an expense is paid — and
 * asserts the arithmetic after every step, including the one property that is easy
 * to get wrong and impossible to notice: **a later cost change must not rewrite an
 * earlier sale's profit.**
 */
describe('Business flow (e2e)', () => {
  let harness: Harness;
  let session: Session;

  let categoryId: string;
  let supplierId: string;
  let productId: string;
  let expenseCategoryId: string;

  /** Captured when the sale is created, then asserted against later. */
  let costAtSale: string;

  beforeAll(async () => {
    harness = await createHarness();
    session = await signIn(harness);

    const category = await write(session, 'post', '/api/admin/categories').send({
      name: `E2E Category ${harness.unique}`,
    });
    categoryId = category.body.data.id;

    const supplier = await write(session, 'post', '/api/admin/suppliers').send({
      name: `E2E Supplier ${harness.unique}`,
    });
    supplierId = supplier.body.data.id;

    const expenseCategory = await write(session, 'post', '/api/admin/expenses/categories')
      .send({ name: `E2E Expenses ${harness.unique}` })
      .expect(201);
    expenseCategoryId = expenseCategory.body.data.id;
  });

  afterAll(async () => {
    // Defensive: if the application failed to boot, `harness` is undefined and the
    // real failure (reported by `beforeAll`) is what the reader needs to see.
    if (harness) {
      await harness.close();
    }
  });

  describe('a product with opening stock', () => {
    it('is created together with an OPENING_STOCK movement', async () => {
      const response = await write(session, 'post', '/api/admin/products').send({
        name: `E2E Breaker ${harness.unique}`,
        categoryId,
        sku: `E2E-${harness.unique}`,
        unit: 'piece',
        costPrice: '4.2500',
        sellingPrice: '7.50',
        minimumStock: 10,
        openingStockQuantity: 120,
      });

      expect(response.status).toBe(201);
      productId = response.body.data.id;

      expect(response.body.data.stockQuantity).toBe(120);
      expect(response.body.data.costPrice).toBe('4.25');

      const movements = await session.agent.get(
        `/api/admin/inventory/movements?productId=${productId}`,
      );

      expect(movements.body.data.items).toHaveLength(1);
      expect(movements.body.data.items[0]).toMatchObject({
        type: 'OPENING_STOCK',
        quantity: 120,
        quantityAfter: 120,
      });
    });

    it('rejects an opening quantity that is not a whole positive number', async () => {
      for (const openingStockQuantity of [-1, 2.5, 0]) {
        const response = await write(session, 'post', '/api/admin/products').send({
          name: `Bad opening ${harness.unique}`,
          categoryId,
          costPrice: '1.0000',
          sellingPrice: '2.00',
          openingStockQuantity,
        });

        // `0` is allowed (nothing on the shelf yet); negative and fractional are not.
        if (openingStockQuantity === 0) {
          expect(response.status).toBe(201);
        } else {
          expect(response.status).toBe(400);
        }
      }
    });

    it('normalises a blank SKU to NULL, so two products without a code can coexist', async () => {
      // The column is unique. Storing `""` would make the second product without a
      // code fail on the unique index — a bug that only appears once someone adds a
      // second uncoded product.
      const first = await write(session, 'post', '/api/admin/products').send({
        name: `No SKU one ${harness.unique}`,
        categoryId,
        sku: '',
        costPrice: '1.0000',
        sellingPrice: '2.00',
      });

      const second = await write(session, 'post', '/api/admin/products').send({
        name: `No SKU two ${harness.unique}`,
        categoryId,
        sku: '',
        costPrice: '1.0000',
        sellingPrice: '2.00',
      });

      expect(first.status).toBe(201);
      expect(second.status).toBe(201);
      expect(first.body.data.sku).toBeNull();
      expect(second.body.data.sku).toBeNull();

      // Whitespace is the same as blank.
      const third = await write(session, 'post', '/api/admin/products').send({
        name: `No SKU three ${harness.unique}`,
        categoryId,
        sku: '   ',
        costPrice: '1.0000',
        sellingPrice: '2.00',
      });

      expect(third.status).toBe(201);
      expect(third.body.data.sku).toBeNull();
    });

    it('normalises blank optional text to NULL rather than storing empty strings', async () => {
      const response = await write(session, 'post', '/api/admin/products').send({
        name: `Blank fields ${harness.unique}`,
        categoryId,
        brand: '  ',
        description: '',
        costPrice: '1.0000',
        sellingPrice: '2.00',
      });

      expect(response.status).toBe(201);
      expect(response.body.data.brand).toBeNull();
      expect(response.body.data.description).toBeNull();
    });
  });

  describe('a purchase', () => {
    it('increases stock, writes a movement and recalculates the weighted average cost', async () => {
      const response = await write(session, 'post', '/api/admin/purchases').send({
        supplierId,
        purchaseDate: new Date().toISOString(),
        notes: 'E2E restock',
        items: [{ productId, quantity: 100, unitCost: '4.4000' }],
      });

      expect(response.status).toBe(201);

      // 120 × 4.25 + 100 × 4.40 = 950 over 220 ⇒ 4.3182
      expect(response.body.data.costUpdates[0]).toMatchObject({
        previousCost: '4.25',
        newCost: '4.3182',
        quantityAdded: 100,
      });

      // The server computed the total; the request never mentioned one.
      expect(response.body.data.purchase.totalAmount).toBe('440.00');

      const product = await session.agent.get(`/api/admin/inventory/${productId}`);
      expect(product.body.data.stockQuantity).toBe(220);
      expect(product.body.data.costPrice).toBe('4.3182');

      const movements = await session.agent.get(
        `/api/admin/inventory/movements?productId=${productId}&type=PURCHASE`,
      );
      expect(movements.body.data.items).toHaveLength(1);
      expect(movements.body.data.items[0]).toMatchObject({
        quantity: 100,
        quantityAfter: 220,
        referenceType: 'Purchase',
      });
    });

    it('refuses a purchase from a supplier that does not exist', async () => {
      const response = await write(session, 'post', '/api/admin/purchases').send({
        supplierId: '00000000-0000-4000-8000-000000000000',
        purchaseDate: new Date().toISOString(),
        items: [{ productId, quantity: 1, unitCost: '1.0000' }],
      });

      expect(response.status).toBe(400);
    });

    it('refuses the same product on two lines, which would make the average ambiguous', async () => {
      const response = await write(session, 'post', '/api/admin/purchases').send({
        supplierId,
        purchaseDate: new Date().toISOString(),
        items: [
          { productId, quantity: 5, unitCost: '4.0000' },
          { productId, quantity: 5, unitCost: '5.0000' },
        ],
      });

      expect(response.status).toBe(400);
    });

    it('leaves stock and cost untouched when a line refers to an unknown product', async () => {
      const before = await session.agent.get(`/api/admin/inventory/${productId}`);

      const response = await write(session, 'post', '/api/admin/purchases').send({
        supplierId,
        purchaseDate: new Date().toISOString(),
        items: [
          { productId, quantity: 10, unitCost: '4.0000' },
          { productId: '00000000-0000-4000-8000-000000000000', quantity: 10, unitCost: '4.0000' },
        ],
      });

      expect(response.status).toBe(400);

      const after = await session.agent.get(`/api/admin/inventory/${productId}`);
      expect(after.body.data.stockQuantity).toBe(before.body.data.stockQuantity);
      expect(after.body.data.costPrice).toBe(before.body.data.costPrice);
    });
  });

  describe('a sale', () => {
    let saleId: string;

    it('decreases stock, captures the cost at the moment of sale and computes COGS', async () => {
      const response = await write(session, 'post', '/api/admin/sales').send({
        saleDate: new Date().toISOString(),
        notes: 'E2E sale',
        // A discounted price, to prove the price is taken from the request while the
        // cost is taken from the server's own data.
        items: [{ productId, quantity: 25, unitPrice: '8.00' }],
      });

      expect(response.status).toBe(201);
      saleId = response.body.data.sale.id;

      const line = response.body.data.sale.items[0];
      expect(line.unitPrice).toBe('8.00');
      expect(line.unitCostAtSale).toBe('4.3182');
      expect(line.lineTotal).toBe('200.00');
      expect(line.cogsLineTotal).toBe('107.96'); // 25 × 4.3182 = 107.955 ⇒ 107.96
      expect(line.grossProfit).toBe('92.04');

      expect(response.body.data.sale.totals).toEqual({
        revenue: '200.00',
        cogs: '107.96',
        grossProfit: '92.04',
      });

      costAtSale = line.unitCostAtSale;

      const product = await session.agent.get(`/api/admin/inventory/${productId}`);
      expect(product.body.data.stockQuantity).toBe(195);
    });

    it('records the outflow as a negative movement with the resulting balance', async () => {
      const movements = await session.agent.get(
        `/api/admin/inventory/movements?productId=${productId}&type=SALE`,
      );

      expect(movements.body.data.items[0]).toMatchObject({
        quantity: -25,
        quantityAfter: 195,
        referenceType: 'Sale',
      });
    });

    it('refuses to sell more than is in stock, and changes nothing', async () => {
      const before = await session.agent.get(`/api/admin/inventory/${productId}`);

      const response = await write(session, 'post', '/api/admin/sales').send({
        saleDate: new Date().toISOString(),
        items: [{ productId, quantity: 100000 }],
      });

      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/stock|المتوفر/i);
      expect(response.body.message).toMatch(/195/);

      const after = await session.agent.get(`/api/admin/inventory/${productId}`);
      expect(after.body.data.stockQuantity).toBe(before.body.data.stockQuantity);
    });

    it('rolls back the whole sale when one line cannot be fulfilled', async () => {
      const before = await session.agent.get(`/api/admin/inventory/${productId}`);

      const response = await write(session, 'post', '/api/admin/sales').send({
        saleDate: new Date().toISOString(),
        items: [
          { productId, quantity: 5 },
          { productId: '00000000-0000-4000-8000-000000000000', quantity: 5 },
        ],
      });

      expect(response.status).toBe(400);

      // The first line must not have been applied.
      const after = await session.agent.get(`/api/admin/inventory/${productId}`);
      expect(after.body.data.stockQuantity).toBe(before.body.data.stockQuantity);
    });

    it('rejects zero, negative and fractional quantities', async () => {
      for (const quantity of [0, -5, 2.5]) {
        const response = await write(session, 'post', '/api/admin/sales').send({
          saleDate: new Date().toISOString(),
          items: [{ productId, quantity }],
        });

        expect(response.status).toBe(400);
      }
    });

    it('does not let a client dictate the cost of goods sold', async () => {
      const response = await write(session, 'post', '/api/admin/sales').send({
        saleDate: new Date().toISOString(),
        items: [{ productId, quantity: 1, unitCostAtSale: '0.01', cogsLineTotal: '0.01' }],
      });

      // The unknown fields are refused outright rather than ignored.
      expect(response.status).toBe(400);

      const sale = await session.agent.get(`/api/admin/sales/${saleId}`);
      expect(sale.body.data.items[0].unitCostAtSale).toBe(costAtSale);
    });

    it('keeps the historical cost when the product cost is changed afterwards', async () => {
      const profitBefore = await session.agent.get('/api/admin/reports/profit');

      const updated = await write(session, 'patch', `/api/admin/products/${productId}`).send({
        costPrice: '99.0000',
      });
      expect(updated.status).toBe(200);
      expect(updated.body.data.costPrice).toBe('99');

      // The line still carries the cost that applied when the goods left.
      const sale = await session.agent.get(`/api/admin/sales/${saleId}`);
      expect(sale.body.data.items[0].unitCostAtSale).toBe(costAtSale);
      expect(sale.body.data.items[0].cogsLineTotal).toBe('107.96');

      // And the reported profit for the period is unchanged.
      const profitAfter = await session.agent.get('/api/admin/reports/profit');
      expect(profitAfter.body.data.cogs).toBe(profitBefore.body.data.cogs);
      expect(profitAfter.body.data.grossProfit).toBe(profitBefore.body.data.grossProfit);
      expect(profitAfter.body.data.netProfit).toBe(profitBefore.body.data.netProfit);

      // The new cost does apply to what is still on the shelf.
      const product = await session.agent.get(`/api/admin/inventory/${productId}`);
      expect(product.body.data.costPrice).toBe('99');

      // …so the inventory valuation moved, while the profit history did not.
      expect(product.body.data.inventoryValue).toBe((195 * 99).toFixed(2));
    });
  });

  describe('a sales return', () => {
    it('brings stock back and reverses revenue and COGS at the original figures', async () => {
      const sales = await session.agent.get(`/api/admin/sales?productId=${productId}`);
      const saleId = sales.body.data.items[0].id;

      const stockBefore = await session.agent.get(`/api/admin/inventory/${productId}`);
      const profitBefore = await session.agent.get('/api/admin/reports/profit');

      const response = await write(session, 'post', `/api/admin/sales/${saleId}/returns`).send({
        returnDate: new Date().toISOString(),
        reason: 'Customer returned the wrong size',
        items: [{ productId, quantity: 5 }],
      });

      expect(response.status).toBe(201);

      const line = response.body.data.items[0];
      // The reversal uses the ORIGINAL sale price and cost — not today's, and not
      // the 99.00 the product's cost was changed to a moment ago.
      expect(line.unitPrice).toBe('8.00');
      expect(line.unitCostAtSale).toBe(costAtSale);
      expect(line.lineTotal).toBe('40.00');
      expect(line.cogsLineTotal).toBe('21.59'); // 5 × 4.3182 = 21.591 ⇒ 21.59

      const stockAfter = await session.agent.get(`/api/admin/inventory/${productId}`);
      expect(stockAfter.body.data.stockQuantity).toBe(stockBefore.body.data.stockQuantity + 5);

      const profitAfter = await session.agent.get('/api/admin/reports/profit');
      expect(
        (Number(profitBefore.body.data.cogs) - Number(profitAfter.body.data.cogs)).toFixed(2),
      ).toBe('21.59');
      expect(
        (Number(profitBefore.body.data.netSales) - Number(profitAfter.body.data.netSales)).toFixed(
          2,
        ),
      ).toBe('40.00');
    });

    it('refuses to return more than was sold', async () => {
      const sales = await session.agent.get(`/api/admin/sales?productId=${productId}`);
      const saleId = sales.body.data.items[0].id;

      const response = await write(session, 'post', `/api/admin/sales/${saleId}/returns`).send({
        returnDate: new Date().toISOString(),
        reason: 'Over-return probe',
        items: [{ productId, quantity: 9999 }],
      });

      expect(response.status).toBe(409);
    });

    it('refuses a return line for a product that is not on the sale', async () => {
      const sales = await session.agent.get(`/api/admin/sales?productId=${productId}`);
      const saleId = sales.body.data.items[0].id;

      const response = await write(session, 'post', `/api/admin/sales/${saleId}/returns`).send({
        returnDate: new Date().toISOString(),
        reason: 'Unknown product probe',
        items: [{ productId: '00000000-0000-4000-8000-000000000000', quantity: 1 }],
      });

      expect(response.status).toBe(400);
    });
  });

  describe('a purchase return', () => {
    it('decreases stock at the cost originally paid', async () => {
      const purchases = await session.agent.get(`/api/admin/purchases?supplierId=${supplierId}`);
      const purchaseId = purchases.body.data.items[0].id;

      const stockBefore = await session.agent.get(`/api/admin/inventory/${productId}`);

      const response = await write(
        session,
        'post',
        `/api/admin/purchases/${purchaseId}/returns`,
      ).send({
        returnDate: new Date().toISOString(),
        reason: 'Supplier delivered the wrong model',
        items: [{ productId, quantity: 10 }],
      });

      expect(response.status).toBe(201);
      expect(response.body.data.items[0].unitCost).toBe('4.4');

      const stockAfter = await session.agent.get(`/api/admin/inventory/${productId}`);
      expect(stockAfter.body.data.stockQuantity).toBe(stockBefore.body.data.stockQuantity - 10);
    });

    it('refuses to return more than was purchased', async () => {
      const purchases = await session.agent.get(`/api/admin/purchases?supplierId=${supplierId}`);
      const purchaseId = purchases.body.data.items[0].id;

      const response = await write(
        session,
        'post',
        `/api/admin/purchases/${purchaseId}/returns`,
      ).send({
        returnDate: new Date().toISOString(),
        reason: 'Over-return probe',
        items: [{ productId, quantity: 100000 }],
      });

      expect(response.status).toBe(409);
    });
  });

  describe('a stock adjustment', () => {
    it('records the reason and the resulting balance', async () => {
      const before = await session.agent.get(`/api/admin/inventory/${productId}`);
      const counted = before.body.data.stockQuantity - 3;

      const response = await write(session, 'post', '/api/admin/inventory/adjustments').send({
        productId,
        countedQuantity: counted,
        reason: 'Damaged in the shop',
      });

      expect(response.status).toBe(201);
      expect(response.body.data).toMatchObject({
        previousQuantity: before.body.data.stockQuantity,
        countedQuantity: counted,
        difference: -3,
        movementType: 'ADJUSTMENT_OUT',
      });

      const movements = await session.agent.get(
        `/api/admin/inventory/movements?productId=${productId}&type=ADJUSTMENT_OUT`,
      );
      expect(movements.body.data.items[0]).toMatchObject({
        quantity: -3,
        reason: 'Damaged in the shop',
      });
    });

    it('requires a reason, so the ledger stays explainable', async () => {
      const response = await write(session, 'post', '/api/admin/inventory/adjustments').send({
        productId,
        countedQuantity: 5,
      });

      expect(response.status).toBe(400);
    });

    it('refuses a count that matches the system, rather than logging a no-op', async () => {
      const before = await session.agent.get(`/api/admin/inventory/${productId}`);

      const response = await write(session, 'post', '/api/admin/inventory/adjustments').send({
        productId,
        countedQuantity: before.body.data.stockQuantity,
        reason: 'Nothing actually changed',
      });

      expect(response.status).toBe(400);
    });

    it('adjusts upward as well as downward', async () => {
      const before = await session.agent.get(`/api/admin/inventory/${productId}`);

      const response = await write(session, 'post', '/api/admin/inventory/adjustments').send({
        productId,
        countedQuantity: before.body.data.stockQuantity + 7,
        reason: 'Found extra stock during the count',
      });

      expect(response.status).toBe(201);
      expect(response.body.data.movementType).toBe('ADJUSTMENT_IN');
      expect(response.body.data.difference).toBe(7);
    });
  });

  describe('an expense', () => {
    it('reduces net profit by exactly its amount and leaves gross profit alone', async () => {
      const before = await session.agent.get('/api/admin/reports/profit');

      const created = await write(session, 'post', '/api/admin/expenses').send({
        expenseCategoryId,
        amount: '321.45',
        description: 'E2E expense',
        expenseDate: new Date().toISOString(),
      });

      expect(created.status).toBe(201);
      expect(created.body.data.amount).toBe('321.45');

      const after = await session.agent.get('/api/admin/reports/profit');

      expect(
        (Number(after.body.data.expenses) - Number(before.body.data.expenses)).toFixed(2),
      ).toBe('321.45');
      expect(
        (Number(before.body.data.netProfit) - Number(after.body.data.netProfit)).toFixed(2),
      ).toBe('321.45');

      // An operating expense is not a cost of goods, so gross profit cannot move.
      expect(after.body.data.grossProfit).toBe(before.body.data.grossProfit);
    });

    it('rejects a zero or negative amount', async () => {
      for (const amount of ['0', '-10.00', '1e3']) {
        const response = await write(session, 'post', '/api/admin/expenses').send({
          expenseCategoryId,
          amount,
          description: 'Invalid amount probe',
          expenseDate: new Date().toISOString(),
        });

        expect(response.status).toBe(400);
      }
    });
  });

  describe('the profit report', () => {
    it('satisfies both accounting identities', async () => {
      const response = await session.agent.get('/api/admin/reports/profit');
      const data = response.body.data;

      const expectedGross = Number(data.netSales) - Number(data.cogs);
      const expectedNet = expectedGross - Number(data.expenses);

      expect(Number(data.grossProfit).toFixed(2)).toBe(expectedGross.toFixed(2));
      expect(Number(data.netProfit).toFixed(2)).toBe(expectedNet.toFixed(2));

      // And net sales is gross sales less returns.
      expect(Number(data.netSales).toFixed(2)).toBe(
        (Number(data.grossSales) - Number(data.salesReturns)).toFixed(2),
      );
    });

    it('agrees with the sales report on the same period', async () => {
      const profit = await session.agent.get('/api/admin/reports/profit');
      const sales = await session.agent.get('/api/admin/reports/sales');

      expect(sales.body.data.grossSales).toBe(profit.body.data.grossSales);
      expect(sales.body.data.cogs).toBe(profit.body.data.cogs);
      expect(sales.body.data.grossProfit).toBe(profit.body.data.grossProfit);
    });

    it('respects a date range', async () => {
      const empty = await session.agent.get(
        `/api/admin/reports/profit?from=${encodeURIComponent('2000-01-01T00:00:00.000Z')}` +
          `&to=${encodeURIComponent('2000-01-02T00:00:00.000Z')}`,
      );

      expect(empty.body.data.grossSales).toBe('0.00');
      expect(empty.body.data.cogs).toBe('0.00');
      expect(empty.body.data.netProfit).toBe('0.00');
      expect(empty.body.data.hasSales).toBe(false);
    });

    it('reports inventory at cost, excluding deactivated products', async () => {
      const products = await session.agent.get('/api/admin/products?pageSize=100');
      const summary = await session.agent.get('/api/admin/inventory/summary');

      const active = products.body.data.items.filter(
        (product: { isActive: boolean }) => product.isActive,
      );

      const expected = active.reduce(
        (total: number, product: { costPrice: string; stockQuantity: number }) =>
          total + Number(product.costPrice) * product.stockQuantity,
        0,
      );

      expect(summary.body.data.inventoryValue).toBe(expected.toFixed(2));
    });
  });

  describe('deactivation instead of deletion', () => {
    it('refuses to delete a product that appears on a document', async () => {
      const response = await write(session, 'delete', `/api/admin/products/${productId}`);

      expect(response.status).toBe(409);
      expect(response.body.message).toMatch(/Deactivate|عطّل/i);
    });

    it('hides a deactivated product from the storefront and blocks selling it', async () => {
      const beforePublic = await session.agent.get(
        `/api/public/products?search=E2E%20Breaker%20${harness.unique}`,
      );
      expect(beforePublic.body.data.meta.total).toBe(1);

      await write(session, 'patch', `/api/admin/products/${productId}`).send({ isActive: false });

      const afterPublic = await session.agent.get(
        `/api/public/products?search=E2E%20Breaker%20${harness.unique}`,
      );
      expect(afterPublic.body.data.meta.total).toBe(0);

      const sale = await write(session, 'post', '/api/admin/sales').send({
        saleDate: new Date().toISOString(),
        items: [{ productId, quantity: 1 }],
      });
      expect(sale.status).toBe(409);
    });

    it('allows deleting a product that was never bought or sold', async () => {
      const created = await write(session, 'post', '/api/admin/products').send({
        name: `E2E Disposable ${harness.unique}`,
        categoryId,
        costPrice: '1.0000',
        sellingPrice: '2.00',
        openingStockQuantity: 3,
      });

      const response = await write(
        session,
        'delete',
        `/api/admin/products/${created.body.data.id}`,
      );

      expect(response.status).toBe(200);

      // Its stock movements go with it; nothing else referenced the row.
      const movements = await harness.prisma.stockMovement.count({
        where: { productId: created.body.data.id },
      });
      expect(movements).toBe(0);
    });

    it('refuses to delete a supplier that has purchases', async () => {
      const response = await write(session, 'delete', `/api/admin/suppliers/${supplierId}`);

      expect(response.status).toBe(409);
    });

    it('refuses to delete a category that still holds products', async () => {
      const response = await write(session, 'delete', `/api/admin/categories/${categoryId}`);

      expect(response.status).toBe(409);
    });
  });

  describe('the stock ledger invariant', () => {
    it('reconciles every product: the cached quantity equals the sum of its movements', async () => {
      const products = await harness.prisma.product.findMany({
        select: { id: true, name: true, stockQuantity: true },
      });

      const movements = await harness.prisma.stockMovement.groupBy({
        by: ['productId'],
        _sum: { quantity: true },
      });
      const ledgerByProduct = new Map(
        movements.map((row) => [row.productId, row._sum.quantity ?? 0]),
      );

      const mismatches = products
        .map((product) => ({
          name: product.name,
          cached: product.stockQuantity,
          ledger: ledgerByProduct.get(product.id) ?? 0,
        }))
        .filter((row) => row.cached !== row.ledger);

      expect(mismatches).toEqual([]);
    });

    it('records the running balance on every movement', async () => {
      const movements = await harness.prisma.stockMovement.findMany({
        where: { productId },
        orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        select: { quantity: true, quantityAfter: true, type: true },
      });

      let running = 0;
      for (const movement of movements) {
        running += movement.quantity;

        // `quantityAfter` must always describe the true resulting balance, which is
        // what lets the owner audit a product without replaying its whole history.
        expect({ type: movement.type, quantityAfter: movement.quantityAfter }).toEqual({
          type: movement.type,
          quantityAfter: running,
        });
      }

      expect(running).toBeGreaterThan(0);
    });
  });

  describe('no transaction leaves a half-finished document', () => {
    it('never stores a purchase line without its effect on stock and cost', async () => {
      // For every purchase line, the product's ledger must contain a matching
      // PURCHASE movement. A mismatch would mean a document was written without its
      // stock effect, or the reverse.
      const lines = await harness.prisma.purchaseItem.findMany({
        select: { purchaseId: true, productId: true, quantity: true },
      });

      const movements = await harness.prisma.stockMovement.findMany({
        where: { type: 'PURCHASE' },
        select: { referenceId: true, productId: true, quantity: true },
      });

      const movementKeys = new Set(
        movements.map((movement) => `${movement.referenceId}:${movement.productId}`),
      );

      for (const line of lines) {
        expect(movementKeys.has(`${line.purchaseId}:${line.productId}`)).toBe(true);
      }
    });

    it('never stores a sale line without its stock movement', async () => {
      const lines = await harness.prisma.saleItem.findMany({
        select: { saleId: true, productId: true },
      });

      const movements = await harness.prisma.stockMovement.findMany({
        where: { type: 'SALE' },
        select: { referenceId: true, productId: true },
      });

      const movementKeys = new Set(
        movements.map((movement) => `${movement.referenceId}:${movement.productId}`),
      );

      for (const line of lines) {
        expect(movementKeys.has(`${line.saleId}:${line.productId}`)).toBe(true);
      }
    });
  });
});
