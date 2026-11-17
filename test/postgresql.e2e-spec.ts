import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import request from 'supertest';

import { SETTING_KEYS } from '../src/common/constants/settings.constants';
import {
  createHarness,
  Harness,
  Session,
  signIn,
  TEST_ADMIN_PASSWORD,
  TEST_ADMIN_USERNAME,
  TEST_ORIGIN,
  write,
} from './harness';

describe('PostgreSQL compatibility (e2e)', () => {
  let harness: Harness;
  let session: Session;
  let categoryId: string;
  let productId: string;
  const saleDate = '2040-06-10T22:30:00.123Z';
  const range = {
    from: '2040-06-10T00:00:00.000Z',
    to: '2040-06-11T23:59:59.999Z',
  };

  beforeAll(async () => {
    harness = await createHarness();
    session = await signIn(harness);
    const category = await write(session, 'post', '/api/admin/categories')
      .send({ name: `PostgreSQL ${harness.unique}` })
      .expect(201);
    categoryId = category.body.data.id;
    const product = await write(session, 'post', '/api/admin/products')
      .send({
        name: `Café ${harness.unique}`,
        categoryId,
        sku: `PG-${harness.unique}`,
        costPrice: '0.1234',
        sellingPrice: '0.29',
        openingStockQuantity: 3,
      })
      .expect(201);
    productId = product.body.data.id;
  });

  afterAll(async () => {
    if (!harness) return;
    try {
      if (productId) {
        const sales = await harness.prisma.saleItem.findMany({
          where: { productId },
          select: { saleId: true },
        });
        await harness.prisma.$transaction([
          harness.prisma.stockMovement.deleteMany({ where: { productId } }),
          harness.prisma.sale.deleteMany({
            where: { id: { in: sales.map((sale) => sale.saleId) } },
          }),
          harness.prisma.product.delete({ where: { id: productId } }),
        ]);
      }
      if (categoryId) await harness.prisma.category.delete({ where: { id: categoryId } });
    } finally {
      await harness.close();
    }
  });

  it('keeps normalized mixed-case owner login working', async () => {
    const response = await request(harness.server())
      .post('/api/admin/auth/login')
      .set('Origin', TEST_ORIGIN)
      .send({ username: `  ${TEST_ADMIN_USERNAME.toUpperCase()}  `, password: TEST_ADMIN_PASSWORD })
      .expect(200);
    expect(response.body.data.username).toBe(TEST_ADMIN_USERNAME);
  });

  it('preserves case and accent insensitive searches and unique SKU comparisons', async () => {
    for (const path of ['/api/admin/products', '/api/public/products', '/api/admin/inventory']) {
      const response = await session.agent
        .get(path)
        .query({ search: `CAFE ${harness.unique.toUpperCase()}` })
        .expect(200);
      expect(response.body.data.items.map((item: { id: string }) => item.id)).toContain(productId);
    }
    await write(session, 'post', '/api/admin/products')
      .send({
        name: `Duplicate SKU ${harness.unique}`,
        categoryId,
        sku: `pg-${harness.unique.toUpperCase()}`,
        costPrice: '1.0000',
        sellingPrice: '2.00',
      })
      .expect(409);
    const expenseCategory = await harness.prisma.expenseCategory.create({
      data: { name: `Café ${harness.unique}` },
    });
    try {
      await expect(
        harness.prisma.expenseCategory.create({ data: { name: `CAFE ${harness.unique}` } }),
      ).rejects.toMatchObject({ code: 'P2002' });
    } finally {
      await harness.prisma.expenseCategory.delete({ where: { id: expenseCategory.id } });
    }
  });

  it('preserves exact captured amounts and UTC instants while bucketing local days', async () => {
    const response = await write(session, 'post', '/api/admin/sales')
      .send({ saleDate, items: [{ productId, quantity: 2 }] })
      .expect(201);
    const sale = await harness.prisma.sale.findUniqueOrThrow({
      where: { id: response.body.data.sale.id },
      include: { items: true },
    });
    expect(sale.saleDate.toISOString()).toBe(saleDate);
    expect(sale.totalAmount.toFixed(2)).toBe('0.58');
    expect(sale.items[0].unitCostAtSale.toFixed(4)).toBe('0.1234');
    expect(sale.items[0].cogsLineTotal.toFixed(2)).toBe('0.25');

    for (const [utcOffsetMinutes, day] of [
      [180, '2040-06-11'],
      [-60, '2040-06-10'],
    ] as const) {
      const report = await session.agent
        .get('/api/admin/reports/sales')
        .query({ ...range, utcOffsetMinutes })
        .expect(200);
      expect(report.body.data.daily).toEqual([{ date: day, sales: '0.58', returns: '0.00' }]);
      expect(report.body.data.grossSales).toBe('0.58');
      expect(report.body.data.cogs).toBe('0.25');
    }
  });

  it('returns the inventory aggregate aliases and exact cost and retail totals', async () => {
    const products = await harness.prisma.product.findMany({
      where: { isActive: true },
      select: { stockQuantity: true, costPrice: true, sellingPrice: true },
    });
    const expected = products.reduce(
      (total, product) => ({
        units: total.units + product.stockQuantity,
        cost: total.cost.add(product.costPrice.mul(product.stockQuantity)),
        retail: total.retail.add(product.sellingPrice.mul(product.stockQuantity)),
      }),
      { units: 0, cost: new Prisma.Decimal(0), retail: new Prisma.Decimal(0) },
    );
    const report = await session.agent.get('/api/admin/reports/inventory').expect(200);
    expect(report.body.data.totalUnits).toBe(expected.units);
    expect(report.body.data.inventoryValue).toBe(expected.cost.toFixed(2));
    expect(report.body.data.retailValue).toBe(expected.retail.toFixed(2));
  });

  it('creates and updates multiple settings atomically with PostgreSQL ON CONFLICT', async () => {
    const keys = [SETTING_KEYS.storeName, SETTING_KEYS.storeTagline];
    const original = await harness.prisma.setting.findMany({ where: { key: { in: keys } } });
    try {
      await harness.prisma.setting.deleteMany({ where: { key: { in: keys } } });
      for (const suffix of ['first', 'updated']) {
        const next = { storeName: `PG ${suffix} ${harness.unique}`, tagline: `Tagline ${suffix}` };
        await write(session, 'patch', '/api/admin/settings').send(next).expect(200);
        const read = await session.agent.get('/api/admin/settings').expect(200);
        expect(read.body.data).toMatchObject(next);
      }
    } finally {
      await harness.prisma.$transaction([
        harness.prisma.setting.deleteMany({ where: { key: { in: keys } } }),
        harness.prisma.setting.createMany({ data: original }),
      ]);
    }
  });

  it('serializes concurrent sales of the last unit and leaves one complete document', async () => {
    const results = await Promise.all(
      [1, 2].map(() =>
        write(session, 'post', '/api/admin/sales').send({
          saleDate,
          items: [{ productId, quantity: 1 }],
        }),
      ),
    );
    expect(results.map((response) => response.status).sort()).toEqual([201, 409]);
    const product = await harness.prisma.product.findUniqueOrThrow({ where: { id: productId } });
    expect(product.stockQuantity).toBe(0);
    const movements = await harness.prisma.stockMovement.findMany({
      where: { productId, type: 'SALE' },
    });
    expect(movements).toHaveLength(2);
    expect(movements.reduce((quantity, movement) => quantity + movement.quantity, 0)).toBe(-3);
    expect(await harness.prisma.saleItem.count({ where: { productId } })).toBe(2);
  });

  it('enforces foreign keys at the database boundary', async () => {
    await expect(
      harness.prisma.expense.create({
        data: {
          expenseCategoryId: randomUUID(),
          amount: '0.01',
          description: 'Invalid relation test',
          expenseDate: new Date(saleDate),
        },
      }),
    ).rejects.toMatchObject({ code: 'P2003' });
  });
});
