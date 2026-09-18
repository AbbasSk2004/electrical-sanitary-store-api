import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { PrismaMariaDb } from '@prisma/adapter-mariadb';
import { PrismaClient } from '@prisma/client';

import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { normalizeUsername } from '../src/auth/username.util';
import { CategoriesService } from '../src/categories/categories.service';
import { DEFAULT_SETTINGS, SETTING_KEYS } from '../src/common/constants/settings.constants';
import { ExpensesService } from '../src/expenses/expenses.service';
import { ProductsService } from '../src/products/products.service';
import { PurchasesService } from '../src/purchases/purchases.service';
import { SalesService } from '../src/sales/sales.service';
import { SettingKey } from '../src/common/constants/settings.constants';
import { SettingsService } from '../src/settings/settings.service';
import { SuppliersService } from '../src/suppliers/suppliers.service';

/**
 * Development seed.
 *
 * ## Why this runs the real application services
 *
 * It would be shorter to `INSERT` rows directly, and it would also be wrong. This
 * seed goes through `PurchasesService` and `SalesService`, which means the sample
 * data is produced by exactly the code paths the owner will use: weighted average
 * costs are genuinely calculated, stock movements are genuinely written, and sale
 * lines genuinely carry the cost that applied when the goods left.
 *
 * The practical benefit is that a successful seed **is** a smoke test of the whole
 * business layer. If it completes, purchases, sales, stock movements and costing
 * all work end to end.
 *
 * ## Safety
 *
 * It refuses to run against a database that already holds products, so it can never
 * overwrite a real shop's records. Use `npm run db:reset` to start over.
 */

/**
 * Sample catalogue for a Lebanese shop, written in the language the customers
 * actually read. Brand names stay in Latin inside the `brand` field (they are
 * trademarks, and the storefront shows them as a badge), while the product *name*
 * transliterates them the way a customer would say them.
 */
const SEED_CATEGORIES = [
  { name: 'قواطع كهربائية', description: 'قواطع آلية وقواطع تفاضلية وحماية لوحات التوزيع.' },
  { name: 'كابلات وأسلاك', description: 'أسلاك التمديدات وكابلات مرنة وقساطل.' },
  { name: 'مفاتيح ومقابس', description: 'مفاتيح حائط ومقابس كهربائية وواجهات.' },
  { name: 'إنارة', description: 'لمبات وكشافات وإضاءة موجهة وتجهيزات خارجية.' },
  { name: 'صحية وسباكة', description: 'خلاطات وصمامات وأنابيب ووصلات.' },
  { name: 'أدوات وملحقات', description: 'أدوات يدوية وأشرطة وطرفيات ومستهلكات.' },
];

const SEED_SUPPLIERS = [
  { name: 'مؤسسة بيروت للكهرباء', phone: '011234567', address: 'سن الفيل، بيروت' },
  { name: 'تكنولاين للتجارة', phone: '017654321', address: 'الدكوانة، المتن' },
  { name: 'دار الصحية ش.م.ل', phone: '013456789', address: 'جل الديب، المتن' },
];

const SEED_EXPENSE_CATEGORIES = [
  'إيجار',
  'كهرباء',
  'ماء',
  'إنترنت',
  'نقل',
  'صيانة',
  'أخرى',
];

interface SeedProduct {
  sku: string;
  name: string;
  brand?: string;
  unit: string;
  costPrice: string;
  sellingPrice: string;
  minimumStock: number;
  openingStockQuantity: number;
  description: string;
  category: string;
}

interface SeedSale {
  daysAgo: number;
  hour: number;
  notes: string;
  /** Named only when a later step needs to point at this sale (a customer return). */
  key?: string;
  lines: Array<{ sku: string; quantity: number; unitPrice?: string }>;
}

const SEED_PRODUCTS: SeedProduct[] = [
  {
    sku: 'SCH-16A-1P',
    name: 'قاطع شنايدر أحادي القطب 16 أمبير',
    brand: 'Schneider',
    unit: 'قطعة',
    costPrice: '4.2500',
    sellingPrice: '7.50',
    minimumStock: 20,
    openingStockQuantity: 120,
    description:
      'قاطع آلي أحادي القطب، 16 أمبير، قدرة قطع 6 كيلو أمبير. لدارات الإنارة والمقابس المنزلية.',
    category: 'قواطع كهربائية',
  },
  {
    sku: 'SCH-32A-2P',
    name: 'قاطع شنايدر ثنائي القطب 32 أمبير',
    brand: 'Schneider',
    unit: 'قطعة',
    costPrice: '9.8000',
    sellingPrice: '16.00',
    minimumStock: 10,
    openingStockQuantity: 45,
    description: 'قاطع آلي ثنائي القطب، 32 أمبير. لسخانات المياه ووحدات التكييف.',
    category: 'قواطع كهربائية',
  },
  {
    sku: 'CBL-25-100',
    name: 'سلك نحاس للتمديدات 2.5 مم² — لفّة 100 متر',
    brand: 'Libancable',
    unit: 'لفّة',
    costPrice: '38.5000',
    sellingPrice: '55.00',
    minimumStock: 5,
    openingStockQuantity: 18,
    description: 'سلك نحاس أحادي القلب معزول بـ PVC، 2.5 مم²، لفّة 100 متر.',
    category: 'كابلات وأسلاك',
  },
  {
    sku: 'CBL-15-100',
    name: 'سلك نحاس للتمديدات 1.5 مم² — لفّة 100 متر',
    brand: 'Libancable',
    unit: 'لفّة',
    costPrice: '26.0000',
    sellingPrice: '39.00',
    minimumStock: 5,
    openingStockQuantity: 22,
    description: 'سلك نحاس أحادي القلب معزول بـ PVC، 1.5 مم²، لفّة 100 متر. لدارات الإنارة.',
    category: 'كابلات وأسلاك',
  },
  {
    sku: 'LEG-2G-1W',
    name: 'مفتاح ليغراند بضغطتين واتجاه واحد',
    brand: 'Legrand',
    unit: 'قطعة',
    costPrice: '3.1000',
    sellingPrice: '5.75',
    minimumStock: 25,
    openingStockQuantity: 90,
    description: 'مفتاح حائط بضغطتين واتجاه واحد مع واجهة بيضاء، 10 أمبير.',
    category: 'مفاتيح ومقابس',
  },
  {
    sku: 'SKT-SCH-16',
    name: 'مقبس شوكو مؤرَّض',
    brand: 'Legrand',
    unit: 'قطعة',
    costPrice: '4.9000',
    sellingPrice: '8.50',
    minimumStock: 20,
    openingStockQuantity: 64,
    description: 'مقبس مؤرَّض 16 أمبير، معيار ألماني، مع واجهة تثبيت.',
    category: 'مفاتيح ومقابس',
  },
  {
    sku: 'LED-BAT-36',
    name: 'كشاف LED خطي 120 سم 36 واط',
    brand: 'Philips',
    unit: 'قطعة',
    costPrice: '11.2000',
    sellingPrice: '19.00',
    minimumStock: 12,
    openingStockQuantity: 38,
    description:
      'كشاف LED بقدرة 36 واط، 120 سم، أبيض محايد 4000K. يغني عن وحدة فلورسنت 2×36 واط.',
    category: 'إنارة',
  },
  {
    sku: 'LED-E27-12',
    name: 'لمبة LED بقاعدة E27 قدرة 12 واط ضوء نهاري',
    brand: 'Philips',
    unit: 'قطعة',
    costPrice: '1.8000',
    sellingPrice: '3.50',
    minimumStock: 40,
    openingStockQuantity: 15,
    description:
      'لمبة LED بقدرة 12 واط، قاعدة E27، ضوء نهاري 6500K. بديل مباشر للامبة متوهجة 100 واط.',
    category: 'إنارة',
  },
  {
    sku: 'TAP-PVC-BK',
    name: 'شريط عازل PVC — أسود',
    brand: '3M',
    unit: 'قطعة',
    costPrice: '0.4500',
    sellingPrice: '1.00',
    minimumStock: 50,
    openingStockQuantity: 4,
    description: 'شريط عازل كهربائي لاصق من PVC، 19 مم × 20 م، أسود.',
    category: 'أدوات وملحقات',
  },
  {
    sku: 'CLP-25-100',
    name: 'مشابك كابلات 2.5 مم (علبة 100)',
    unit: 'علبة',
    costPrice: '1.2000',
    sellingPrice: '2.50',
    minimumStock: 20,
    openingStockQuantity: 55,
    description: 'مشابك بلاستيكية لكابلات 2.5 مم²، بالتسمير، علبة 100.',
    category: 'أدوات وملحقات',
  },
  {
    sku: 'PLM-BM-01',
    name: 'خلاط مغسلة بذراع واحد كروم',
    brand: 'Grohe',
    unit: 'قطعة',
    costPrice: '28.0000',
    sellingPrice: '45.00',
    minimumStock: 6,
    openingStockQuantity: 14,
    description: 'خلاط مغسلة بذراع واحد، كروم مصقول، مع سيفون منبثق.',
    category: 'صحية وسباكة',
  },
  {
    sku: 'PLM-BV-12',
    name: 'صمام كروي نحاسي 1/2 إنش',
    unit: 'قطعة',
    costPrice: '3.4000',
    sellingPrice: '6.50',
    minimumStock: 30,
    openingStockQuantity: 72,
    description: 'صمام كروي نحاسي مفتوح بالكامل، 1/2 إنش، سنّ أنثوي، بمقبض رافعة.',
    category: 'صحية وسباكة',
  },
  {
    sku: 'PLM-PPR-20',
    name: 'أنبوب PPR 20 مم — طول 4 أمتار',
    unit: 'طول',
    costPrice: '2.9000',
    sellingPrice: '5.00',
    minimumStock: 40,
    openingStockQuantity: 160,
    description: 'أنبوب PPR للماء الساخن والبارد، قطر 20 مم، طول 4 أمتار.',
    category: 'صحية وسباكة',
  },
  {
    sku: 'PLM-HOSE-40',
    name: 'خرطوم مرن مجدول 1/2 إنش — 40 سم',
    unit: 'قطعة',
    costPrice: '1.5000',
    sellingPrice: '3.00',
    minimumStock: 40,
    openingStockQuantity: 95,
    description: 'خرطوم مرن مجدول من الفولاذ المقاوم للصدأ، 1/2 إنش × 1/2 إنش، 40 سم.',
    category: 'صحية وسباكة',
  },
  // The four below exist for their *names* as much as their prices: a long Arabic
  // name and a long description are what break a table cell, a card and a WhatsApp
  // message, and none of the short entries above would have shown that.
  {
    sku: 'SCH-RCD-4P-40-30',
    name: 'قاطع تفاضلي شنايدر رباعي المسارات 40 أمبير 30 ميلي أمبير — حماية من التسرب الأرضي',
    brand: 'Schneider',
    unit: 'قطعة',
    costPrice: '42.0000',
    sellingPrice: '68.00',
    minimumStock: 4,
    openingStockQuantity: 10,
    description:
      'قاطع تفاضلي (RCD) رباعي المسارات، 40 أمبير، حساسية 30 ميلي أمبير، يحمي الأشخاص من ' +
      'التسرب الأرضي والصدمة الكهربائية في الدارات التي تتغذى على أكثر من دائرة فرعية.',
    category: 'قواطع كهربائية',
  },
  {
    sku: 'SKT-SCH-2G-IP44',
    name: 'مقبس شوكو مزدوج مع غطاء واقٍ من الرطوبة',
    brand: 'Legrand',
    unit: 'قطعة',
    costPrice: '8.2000',
    sellingPrice: '14.50',
    minimumStock: 15,
    openingStockQuantity: 40,
    description:
      'مقبس مزدوج مؤرَّض 16 أمبير مع غطاء واقٍ بدرجة حماية IP44. للحمّامات والمطابخ ' +
      'والشرفات والأماكن المكشوفة من الرذاذ.',
    category: 'مفاتيح ومقابس',
  },
  {
    sku: 'LED-FLD-50-IP65',
    name: 'كشاف LED خارجي مقاوم للماء 50 واط بجسم من الألمنيوم الأسود',
    brand: 'Philips',
    unit: 'قطعة',
    costPrice: '18.5000',
    sellingPrice: '31.00',
    minimumStock: 8,
    openingStockQuantity: 26,
    description:
      'كشاف ليد (فلود) بقدرة 50 واط، ضوء أبيض 6500K، بدرجة حماية IP65 ضد الماء والغبار، ' +
      'بجسم من الألمنيوم المصبوب وزجاج مقاوم للصدمات. لساحات البناء ومداخل المتاجر.',
    category: 'إنارة',
  },
  {
    sku: 'PLM-SHW-THERM',
    name: 'خلاط دش حراري أحادي الذراع مع عمود ومسّاك ومبدّل أوضاع',
    brand: 'Grohe',
    unit: 'طقم',
    costPrice: '62.0000',
    sellingPrice: '98.00',
    minimumStock: 3,
    openingStockQuantity: 7,
    description:
      'طقم خلاط دش حراري كروم مصقول، مع صمّام تحكّم في الحرارة وأمن ضد الحرق، وعمود غسّال ' +
      'بارتفاع متغيّر وذراع دش ومبدّل أوضاع. يشمل خراطيم التوصيل ووصلات التثبيت.',
    category: 'صحية وسباكة',
  },
];

/** Dates relative to now, so the sample history always looks recent. */
function daysAgo(days: number, hour = 10): Date {
  const date = new Date();
  date.setDate(date.getDate() - days);
  date.setHours(hour, 0, 0, 0);
  return date;
}

async function seed(): Promise<void> {
  const logger = new Logger('Seed');
  const app = await NestFactory.createApplicationContext(AppModule, {
    // `log` is included so the seed reports its progress; Nest's startup banner is
    // not, because it would bury the useful lines.
    logger: ['error', 'warn', 'log'],
  });

  const config = app.get(ConfigService);
  const prisma = new PrismaClient({
    adapter: new PrismaMariaDb(config.getOrThrow<string>('databaseUrl')),
  });

  try {
    const existingProducts = await prisma.product.count();
    if (existingProducts > 0) {
      logger.error(
        `Refusing to seed: the database already contains ${existingProducts} product(s). ` +
          'Run `npm run db:reset` if you really want to start over.',
      );
      process.exitCode = 1;
      return;
    }

    // ── Admin ─────────────────────────────────────────────────────────────────
    // Normalised exactly like the login DTO normalises input, so an ADMIN_USERNAME
    // of "Owner" still produces an account that "owner" can sign into.
    const username = normalizeUsername(config.getOrThrow<string>('seedAdmin.username'));
    const password = config.getOrThrow<string>('seedAdmin.password');
    const authService = app.get(AuthService);

    await prisma.admin.upsert({
      where: { username },
      update: {},
      create: {
        username,
        passwordHash: await authService.hashPassword(password),
        isActive: true,
      },
    });
    logger.log(`Admin account ready: "${username}"`);

    // ── Settings ──────────────────────────────────────────────────────────────
    //
    // Everything customer-facing is Arabic, and everything that could be mistaken
    // for a real shop is deliberately not: "شارع الاختبار" is not a street, and the
    // all-zero phone and WhatsApp numbers cannot belong to anybody. A development
    // dataset that used a real number would send a tester's enquiry — or, worse, a
    // customer's — to a stranger.
    //
    // Opening hours come from `DEFAULT_SETTINGS` rather than being repeated here, so
    // the storefront, the admin placeholder and the seed cannot drift apart.
    const settings: Record<SettingKey, string> = {
      ...DEFAULT_SETTINGS,
      [SETTING_KEYS.storeName]: 'نور للكهرباء والصحية',
      [SETTING_KEYS.storeTagline]: 'كهربائيات وصحية للبيت والورشة',
      [SETTING_KEYS.storeDescription]:
        'قطع كهربائية وتجهيزات صحية للمنازل والمتاجر والمقاولين في عين بعال وصور وجوارهما. ' +
        'تصفّح الكتالوج واطلب عبر واتساب — الدفع نقداً عند الاستلام أو التوصيل.',
      [SETTING_KEYS.storeAddress]:
        'شارع الاختبار، مفرق عين بعال، قضاء صور، لبنان (عنوان تجريبي للتطوير)',
      [SETTING_KEYS.storePhone]: '07 000 000',
      [SETTING_KEYS.storeWhatsappNumber]: '96170000000',
      [SETTING_KEYS.storeEmail]: 'test@example.com',
    };

    for (const [key, value] of Object.entries(settings)) {
      await prisma.setting.upsert({
        where: { key },
        update: {},
        create: { key, value },
      });
    }
    logger.log('Store settings seeded');

    // ── Expense categories ────────────────────────────────────────────────────
    const expensesService = app.get(ExpensesService);
    const expenseCategories = await expensesService.findCategories();
    const existingCategoryNames = new Set(expenseCategories.map((row) => row.name));

    for (const name of SEED_EXPENSE_CATEGORIES) {
      if (!existingCategoryNames.has(name)) {
        await expensesService.createCategory({ name });
      }
    }
    logger.log(`${SEED_EXPENSE_CATEGORIES.length} expense categories ready`);

    // ── Categories ────────────────────────────────────────────────────────────
    const categoriesService = app.get(CategoriesService);
    const categoryIdByName = new Map<string, string>();

    for (const [index, category] of SEED_CATEGORIES.entries()) {
      const created = await categoriesService.create({ ...category, sortOrder: index });
      categoryIdByName.set(category.name, created.id);
    }
    logger.log(`${SEED_CATEGORIES.length} categories created`);

    // ── Suppliers ─────────────────────────────────────────────────────────────
    const suppliersService = app.get(SuppliersService);
    const suppliers = [];
    for (const supplier of SEED_SUPPLIERS) {
      suppliers.push(await suppliersService.create(supplier));
    }
    logger.log(`${suppliers.length} suppliers created`);

    // ── Products, each with the stock already on the shelf ────────────────────
    const productsService = app.get(ProductsService);
    const productIdBySku = new Map<string, string>();

    for (const product of SEED_PRODUCTS) {
      const created = await productsService.create({
        name: product.name,
        categoryId: categoryIdByName.get(product.category) as string,
        sku: product.sku,
        brand: product.brand,
        unit: product.unit,
        description: product.description,
        costPrice: product.costPrice,
        sellingPrice: product.sellingPrice,
        minimumStock: product.minimumStock,
        openingStockQuantity: product.openingStockQuantity,
      });

      productIdBySku.set(product.sku, created.id);
    }

    logger.log(`${productIdBySku.size} products created with opening stock movements`);

    // ── Purchases: stock in, weighted average cost recalculated ───────────────
    const purchasesService = app.get(PurchasesService);
    const requireProduct = (sku: string): string => {
      const id = productIdBySku.get(sku);
      if (!id) {
        throw new Error(`Seed product "${sku}" was not created`);
      }
      return id;
    };

    const monthlyRestock = await purchasesService.create({
      supplierId: suppliers[0].id,
      purchaseDate: daysAgo(21, 9).toISOString(),
      notes: 'تعزيز مخزون شهري — كهربائيات. دُفع نقداً عند التسليم.',
      items: [
        // Bought above the opening cost, so the weighted average genuinely moves.
        { productId: requireProduct('SCH-16A-1P'), quantity: 100, unitCost: '4.4000' },
        { productId: requireProduct('CBL-25-100'), quantity: 10, unitCost: '40.0000' },
        { productId: requireProduct('LED-E27-12'), quantity: 200, unitCost: '1.9500' },
        { productId: requireProduct('TAP-PVC-BK'), quantity: 300, unitCost: '0.5000' },
      ],
    });

    await purchasesService.create({
      supplierId: suppliers[2].id,
      purchaseDate: daysAgo(14, 11).toISOString(),
      notes: 'طلبية صحية — نقداً.',
      items: [
        { productId: requireProduct('PLM-BM-01'), quantity: 10, unitCost: '29.5000' },
        { productId: requireProduct('PLM-PPR-20'), quantity: 50, unitCost: '3.0000' },
      ],
    });

    await purchasesService.create({
      supplierId: suppliers[1].id,
      purchaseDate: daysAgo(16, 10).toISOString(),
      notes: 'وصل حديثاً — قواطع تفاضلية وكشافات خارجية.',
      items: [
        { productId: requireProduct('SCH-RCD-4P-40-30'), quantity: 20, unitCost: '42.5000' },
        { productId: requireProduct('SKT-SCH-2G-IP44'), quantity: 60, unitCost: '8.4000' },
        { productId: requireProduct('LED-FLD-50-IP65'), quantity: 40, unitCost: '19.0000' },
        { productId: requireProduct('PLM-SHW-THERM'), quantity: 12, unitCost: '63.0000' },
      ],
    });

    // Two cable rolls arrived damaged and went back to the supplier. The return
    // reverses the cost that was actually paid on the purchase line, which is why
    // it carries no price of its own.
    await purchasesService.createReturn(monthlyRestock.purchase.id, {
      returnDate: daysAgo(11, 10).toISOString(),
      reason: 'لفّتان تالفتان من المورّد — أعيدتا قبل الاستخدام.',
      items: [{ productId: requireProduct('CBL-25-100'), quantity: 2 }],
    });

    logger.log('3 purchases and 1 purchase return recorded — weighted average cost recalculated');

    // ── Sales: stock out, cost frozen per line ────────────────────────────────
    const salesService = app.get(SalesService);

    const salePlan: SeedSale[] = [
      {
        daysAgo: 9,
        hour: 10,
        notes: 'بيع نقدي — زبون من المتجر.',
        lines: [
          { sku: 'SCH-16A-1P', quantity: 6 },
          { sku: 'CBL-25-100', quantity: 2 },
        ],
      },
      {
        key: 'electrician',
        daysAgo: 7,
        hour: 15,
        notes: 'بيع نقدي — كهربائي، عمل في موقع.',
        lines: [
          { sku: 'SCH-32A-2P', quantity: 4 },
          { sku: 'SCH-RCD-4P-40-30', quantity: 3 },
          { sku: 'LEG-2G-1W', quantity: 12 },
          { sku: 'SKT-SCH-16', quantity: 8 },
          { sku: 'SKT-SCH-2G-IP44', quantity: 10 },
          { sku: 'TAP-PVC-BK', quantity: 20 },
        ],
      },
      {
        daysAgo: 5,
        hour: 12,
        notes: 'بيع نقدي — سبّاك، ترميم شقة.',
        lines: [
          { sku: 'PLM-PPR-20', quantity: 30 },
          { sku: 'PLM-BV-12', quantity: 10 },
          { sku: 'PLM-HOSE-40', quantity: 12 },
          { sku: 'PLM-SHW-THERM', quantity: 2 },
        ],
      },
      {
        daysAgo: 3,
        hour: 17,
        // Demonstrates a negotiated price: the batten sold below catalogue value.
        // The cost recorded on the line is unaffected, which is the whole point of
        // capturing `unitCostAtSale` rather than deriving profit from the price.
        notes: 'بيع نقدي — طلبية بالجملة، سعر مُتّفق عليه فوراً.',
        lines: [
          { sku: 'LED-BAT-36', quantity: 8, unitPrice: '17.50' },
          { sku: 'CBL-15-100', quantity: 3 },
        ],
      },
      {
        daysAgo: 1,
        hour: 11,
        notes: 'بيع نقدي — زبون عابر، دفع عند الاستلام.',
        lines: [
          { sku: 'LED-E27-12', quantity: 24 },
          { sku: 'LED-FLD-50-IP65', quantity: 6 },
          { sku: 'CLP-25-100', quantity: 6 },
          { sku: 'PLM-BM-01', quantity: 2 },
        ],
      },
      {
        // Today, so the dashboard's "today" cards have something to show.
        // These quantities are chosen to leave the catalogue in the two states the
        // owner most needs to see demonstrated: the clips sell out completely, and
        // the battens fall below their reorder level.
        daysAgo: 0,
        hour: 9,
        notes: 'بيع نقدي — مقاول، عمل صغير.',
        lines: [
          { sku: 'LED-BAT-36', quantity: 22 },
          { sku: 'CLP-25-100', quantity: 49 },
          { sku: 'PLM-BV-12', quantity: 5 },
        ],
      },
    ];

    const createdSaleIds = new Map<string, string>();
    const requireSale = (key: string): string => {
      const id = createdSaleIds.get(key);
      if (!id) {
        throw new Error(`Seed sale "${key}" was not created`);
      }
      return id;
    };

    for (const sale of salePlan) {
      const created = await salesService.create({
        saleDate: daysAgo(sale.daysAgo, sale.hour).toISOString(),
        notes: sale.notes,
        items: sale.lines.map((line) => ({
          productId: requireProduct(line.sku),
          quantity: line.quantity,
          ...(line.unitPrice ? { unitPrice: line.unitPrice } : {}),
        })),
      });

      if (sale.key) {
        createdSaleIds.set(sale.key, created.sale.id);
      }
    }

    // The electrician's customer brought two sockets back the next day — the wrong
    // finish. Price and cost both come from the original line, so the reversal
    // matches what was booked rather than a number invented now.
    await salesService.createReturn(requireSale('electrician'), {
      returnDate: daysAgo(6, 10).toISOString(),
      reason: 'الزبون أعاد قطعتين — اللون غير مناسب.',
      items: [{ productId: requireProduct('SKT-SCH-16'), quantity: 2 }],
    });

    logger.log(
      `${salePlan.length} sales and 1 customer return recorded — stock decreased, cost captured per line`,
    );

    // ── Expenses ──────────────────────────────────────────────────────────────
    const refreshedCategories = await expensesService.findCategories();
    const expenseCategoryIdByName = new Map(refreshedCategories.map((row) => [row.name, row.id]));

    const expensePlan = [
      { category: 'إيجار', amount: '450.00', description: 'إيجار المتجر — الشهر الحالي', days: 12 },
      {
        category: 'كهرباء',
        amount: '78.50',
        description: 'فاتورة كهرباء — الشهر الحالي',
        days: 8,
      },
      {
        category: 'إنترنت',
        amount: '35.00',
        description: 'اشتراك إنترنت — الشهر الحالي',
        days: 6,
      },
      { category: 'نقل', amount: '22.00', description: 'وقود سيارة التوصيل', days: 4 },
      { category: 'صيانة', amount: '60.00', description: 'تصليح شبك المتجر', days: 2 },
    ];

    for (const expense of expensePlan) {
      await expensesService.create({
        expenseCategoryId: expenseCategoryIdByName.get(expense.category) as string,
        amount: expense.amount,
        description: expense.description,
        expenseDate: daysAgo(expense.days, 9).toISOString(),
      });
    }

    logger.log(`${expensePlan.length} expenses recorded`);

    // ── Summary ───────────────────────────────────────────────────────────────
    const storeName = (await app.get(SettingsService).getAdminSettings()).storeName;

    logger.log('──────────────────────────────────────────────────────────────');
    logger.log(`Seed complete for "${storeName}"`);
    logger.log(`Sign in at the admin UI as "${username}".`);
    logger.log('The address, phone and WhatsApp number are fictional test values.');
    logger.log('Replace them in Admin → Settings before going live, or the');
    logger.log('storefront\'s "Order via WhatsApp" button sends nothing anywhere.');
    logger.log('──────────────────────────────────────────────────────────────');
  } finally {
    await prisma.$disconnect();
    await app.close();
  }
}

seed().catch((error: unknown) => {
  console.error('Seed failed:', error);
  process.exit(1);
});
