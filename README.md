# Store Backend — API

NestJS modular monolith serving two clearly separated API areas for a single-owner
electrical & sanitary retail shop:

- **`/api/public/*`** — the storefront. No authentication. Publishes only what a customer
  may see.
- **`/api/admin/*`** — the back office. Session-cookie authenticated. Owns stock, cost,
  prices and profit.

The backend is the **single source of truth**. Prices, stock levels, line totals, cost of
goods sold and profit are computed here from the database. The frontend presents them and
never calculates an authoritative figure.

---

## Table of contents

1. [Tech stack](#tech-stack)
2. [Requirements](#requirements)
3. [Installation](#installation)
4. [Environment variables](#environment-variables)
5. [NestJS architecture](#nestjs-architecture)
6. [Module structure](#module-structure)
7. [PostgreSQL setup](#postgresql-setup)
8. [Database structure](#database-structure)
9. [Business rules](#business-rules)
10. [Migrations](#migrations)
11. [Seeds](#seeds)
12. [Authentication](#authentication)
13. [JWT](#jwt)
14. [HTTP-only cookies](#http-only-cookies)
15. [Authorization / RBAC](#authorization--rbac)
16. [Public API](#public-api)
17. [Admin API](#admin-api)
18. [API structure](#api-structure)
19. [Running in development](#running-in-development)
20. [Production build and start](#production-build-and-start)
21. [Important commands](#important-commands)
22. [Troubleshooting](#troubleshooting)
23. [Deployment](#deployment)
24. [Security notes](#security-notes)

---

## Tech stack

| | Version | Why |
|---|---|---|
| NestJS | 11.x | Modules, DI, guards, pipes — standard patterns, no custom framework |
| TypeScript | 5.9 | Strict mode, `noUnusedLocals`, `noImplicitAny` |
| Prisma | 7.10 + `@prisma/adapter-pg` | Schema-first ORM; the driver adapter owns the connection pool |
| PostgreSQL | 18+ | UTF-8, ICU collation, transactions and row locks |
| Passport + `passport-jwt` | 0.7 / 4.x | JWT verification, cookie extractor |
| `bcrypt` | 6.x | Password hashing at cost 12 |
| `class-validator` + `class-transformer` | 0.15 / 0.5 | DTO validation and transformation |
| `@nestjs/throttler` | 6.x | Login rate limiting |
| `helmet` | 8.x | Security headers |
| `decimal.js` (via `Prisma.Decimal`) | 10.x | Decimal-safe money arithmetic |
| `cloudinary` | 2.x | Optional image storage |
| Jest + Supertest | 29 / 7 | Unit and end-to-end tests |

> **Prisma 7 note.** The datasource URL is no longer declared in `schema.prisma`. The CLI
> reads it from `prisma.config.ts`; the application passes it to the MariaDB driver adapter
> in `src/prisma/prisma.service.ts`. Both read the same `DATABASE_URL`.

---

## Requirements

- **Node.js 20+** (built and verified on 22.15)
- **PostgreSQL 18+** with UTF-8 and ICU, running and reachable
- npm 10+

A database is required for the API, migrations, the seed and the end-to-end tests. It is
**not** required for `npm test` (unit tests).

---

## Installation

```bash
cd backend
npm install
```

Two applications in this repository are installed separately — deliberately not an npm
workspace. Independent `node_modules` trees keep each app's dependency versions honest.

---

## Environment variables

```bash
cp .env.example .env
```

Every variable is documented in `.env.example`. **There are no fallbacks**: the API refuses
to start with a fatal error listing *all* problems at once, so a bad configuration cannot
reach production silently. Validation lives in `src/config/env.validation.ts` and runs via
`ConfigModule.forRoot({ validate })` before the process serves traffic.

### Required

| Variable | Notes |
|---|---|
| `DATABASE_URL` | `postgresql://user:password@host:5432/store_db?sslmode=verify-full` |
| `DATABASE_SSL_CA_FILE` or `DATABASE_SSL_CA_PEM` | Remote API connections require one CA source: a readable file or the actual multiline Aiven CA certificate. PEM and a file/URL `sslrootcert` cannot be combined. |
| `JWT_SECRET` | ≥ 32 characters. Placeholder-looking values are rejected. Generate with `node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"` |
| `CORS_ORIGINS` | Comma-separated **exact** origins. A `*` is rejected at boot. |
| `ADMIN_USERNAME` | The owner's username, used by the seed |
| `ADMIN_PASSWORD` | The owner's password, used by the seed |

### Optional

| Variable | Default | Notes |
|---|---|---|
| `NODE_ENV` | `development` | `production` enables `Secure` cookies and disables Swagger |
| `PORT` | `3001` | |
| `JWT_EXPIRES_IN` | `7d` | Session lifetime; the cookie lifetime follows it |
| `COOKIE_SECURE` | derived from `NODE_ENV` | Set explicitly only behind a TLS-terminating proxy |
| `COOKIE_DOMAIN` | unset | Only when the API shares a parent domain with the frontend |
| `THROTTLE_LOGIN_TTL_SECONDS` | `60` | Login rate-limit window |
| `THROTTLE_LOGIN_LIMIT` | `5` | Attempts per window, per IP |
| `CLOUDINARY_CLOUD_NAME` / `_API_KEY` / `_API_SECRET` | unset | **All three or none.** Without them uploads return 503 and images can only be attached by URL |

`src/config/configuration.ts` maps the raw environment into a typed object read through
`ConfigService` — no service reads `process.env` directly.

> **Reminder:** create `backend/.env` locally before starting the server, and set the same
> variables in your hosting provider's environment settings when deploying. `.env` is
> gitignored; only `.env.example` is committed.

---

## NestJS architecture

A **modular monolith**: one deployable process, one database, feature modules with clear
boundaries. Not microservices, not CQRS, not an event bus — a shop with one owner needs the
stock ledger to be correct, and correctness is easier to guarantee in one process with one
connection pool.

### Layers

```
HTTP request
   │
   ├─ helmet                  security headers
   ├─ cookie-parser           parses admin_session
   ├─ CORS                    exact origin allow-list, credentials allowed
   ├─ AdminAuthGuard  (global) 401 unless the route is @Public()
   ├─ CsrfGuard       (global) origin check + double-submit token on writes
   ├─ ValidationPipe  (global) whitelist, forbid unknown fields, transform
   ▼
Controller                    parse → one service call → return
   ▼
Service                       ALL business logic and every transaction
   ▼
PrismaService                 the database (no repository layer)
   ▼
ResponseEnvelopeInterceptor   { success, message, data }
AllExceptionsFilter           { success: false, statusCode, message, errors? }
```

`configureApp()` in `src/app.setup.ts` installs all of the above. It is deliberately shared
with the end-to-end tests, so the tests exercise the same pipeline the server runs.

Controllers are thin: no controller contains a calculation, a stock check, or more than one
database call.

### Transactions

Four operations run inside a single `prisma.$transaction`:

| Operation | What must happen together |
|---|---|
| Product creation with opening stock | The product row and its `OPENING_STOCK` movement |
| Purchase | Document, lines, stock increases, new weighted average costs |
| Sale | Document, lines (with captured cost), stock decreases, movements |
| Adjustment / return | Document, stock change, movement |

### Why stock is safe

`StockLedgerService` is the only code that writes `products.stock_quantity`:

1. **A movement is always written** — the only code that changes stock also writes the
   ledger row, in the same transaction, in the same call.
2. **Stock can never go negative** — a decrease is a conditional atomic update
   (`... WHERE id = ? AND stock_quantity >= ?`). Two concurrent sales of the last item
   cannot both succeed.
3. **The resulting balance is recorded** on every movement (`quantity_after`).

Costing additionally reads products with `SELECT ... FOR UPDATE`, in ascending id order,
so concurrent purchases calculate weighted average cost from the latest locked row. Ordered locking reduces deadlocks between multi-line documents.

---

## Module structure

```
src/
├── main.ts                       bootstrap only: logger, port, startup log
├── app.setup.ts                  helmet, CORS, cookies, pipes, Swagger
├── app.module.ts                 wires every module + the global providers
│
├── config/                       environment loading and boot-time validation
├── prisma/                       PrismaService (global module)
├── common/
│   ├── constants/                setting keys, stock reference types, upload limits
│   ├── decorators/               @Public, @SkipCsrf, @CurrentAdmin, @ResponseMessage
│   ├── dto/                      pagination and date-range query DTOs
│   ├── filters/                  AllExceptionsFilter, error envelope
│   ├── guards/                   AdminAuthGuard, CsrfGuard
│   ├── interceptors/             ResponseEnvelopeInterceptor
│   ├── pipes/                    validation error flattening
│   ├── types/                    Express.User augmentation, JWT payload
│   ├── utils/                    money, slug, crypto, duration, env, stock-status, transform
│   └── validators/               MoneyField, QuantityField, CountedQuantityField
│
├── auth/                         login, logout, session, JWT strategy
├── categories/                   category CRUD
├── products/                     product CRUD, images, opening stock
├── suppliers/                    supplier directory
├── inventory/                    THE STOCK LEDGER + adjustments
├── purchases/                    purchases, purchase returns, weighted average cost
├── sales/                        sales, sales returns, cost capture
├── expenses/                     expenses and their categories
├── reports/                      all reports and the dashboard
├── settings/                     store settings (public-safe projection)
├── uploads/                      image storage (optional)
├── public/                       the storefront API
└── health/                       liveness probe
```

### Dependency graph (acyclic)

```
public ──▶ settings
reports ─▶ inventory, expenses
sales ───▶ inventory
purchases▶ inventory, suppliers
products ─▶ inventory, uploads
```

`inventory` depends on nothing in the feature set, which is what lets `products`,
`purchases` and `sales` all route their stock changes through it without creating a cycle.

---

## PostgreSQL setup

PostgreSQL **18 or newer** with ICU support is required. The baseline uses a
nondeterministic ICU collation for case/accent-insensitive equality and `LIKE`.
PostgreSQL 18 is required because older versions do not support that `LIKE` behavior.
Do not add Prisma `mode: 'insensitive'`, which generates incompatible `ILIKE`.

Create an empty UTF-8 development database, set `DATABASE_URL`, then run:

```bash
npm run db:generate
npm run db:deploy
npm run db:test:setup
npm run test:e2e
```

Tests permit only loopback database names ending `_test` or `_restore`, use a
separate database, and create their own fixtures. No production credentials are used.

For Aiven Free, choose **Europe**, **Free-1-1gb**, and PostgreSQL 18. Remote URLs
require `sslmode=verify-full`. The API accepts the downloaded Aiven CA through
`DATABASE_SSL_CA_FILE` or `DATABASE_SSL_CA_PEM`; the latter must contain actual
multiline PEM text. Both paths verify the certificate and server hostname and
require no certificate writes. Choose one CA source, and omit URL `sslrootcert`
when using inline PEM. Prisma migration commands and native backup commands
remain file-based and require their documented CA file settings.
Each API process is capped at five connections. Budget deployment revision overlap,
backup/migration sessions and administration within the service's 20 connections.

The old MySQL schema and SQL history are archived under `prisma/mysql-history`;
only `prisma/migrations` contains active PostgreSQL migrations. Never execute
archived MySQL SQL against PostgreSQL. All financial scales and UUID keys are retained.

See [migration and cutover runbook](docs/MYSQL-POSTGRESQL-MIGRATION.md) and
[backup/recovery procedure](docs/BACKUP-RECOVERY.md). Store real credentials and
verified backups only in ignored `backups/` or private environment/secret storage.
Production deployment, environment changes, and MySQL retirement require approval.

---

## Database structure

**17 application tables** (plus Prisma's own `_prisma_migrations`). The schema is
`prisma/schema.prisma`; this section explains the design.

### Conventions

- Table names plural `snake_case`, and **every column is explicitly `@map`ped** to
  `snake_case`. Prisma would otherwise name columns after the field verbatim
  (`stockQuantity`), which is hostile to anyone writing a report query by hand.
- Primary keys are **UUID v4** strings — no enumerable ids, and an id can be generated
  before an insert. Public URLs use slugs instead of ids.
- Money is `DECIMAL`, never `FLOAT`.
- Timestamps are UTC `TIMESTAMP(3)` without time zone — millisecond precision, so movements written in one
  transaction keep their order.

### Money: two scales, on purpose

| Scale | Used for |
|---|---|
| `DECIMAL(12,2)` | Anything the owner sees: prices, line totals, document totals, expenses |
| `DECIMAL(12,4)` | The internal cost basis: the weighted average cost, and the cost captured on a sale line |

Rounding an average cost to cents on every purchase leaks value over many purchases. The
basis keeps four decimals and every derived amount is rounded to cents exactly once, when a
line total is produced. All arithmetic goes through `common/utils/money.util.ts`.

### Tables

| Table | Purpose | Notes |
|---|---|---|
| `admins` | The one owner account | `username` unique, `password_hash` bcrypt |
| `categories` | Catalogue grouping | `slug` unique, `sort_order`, `is_active` |
| `products` | The catalogue | `slug` unique, `sku` unique **nullable**, `cost_price` 4dp, `selling_price` 2dp, `stock_quantity`, `minimum_stock`, `is_active` |
| `product_images` | Product photographs | `public_id` for provider cleanup, `sort_order`, `is_primary` |
| `suppliers` | Who the shop buys from | No payables — purchases are cash |
| `purchases` | Stock in, cash out | `purchase_date`, `total_amount`, `supplier_id` |
| `purchase_items` | Purchase lines | `unit_cost` 4dp, `line_total` 2dp |
| `purchase_returns` | Goods sent back | Own date and reason; `purchase_id` nullable |
| `purchase_return_items` | Return lines | `unit_cost` copied from the purchase line |
| `sales` | Cash sales | `sale_date`, `total_amount` |
| `sale_items` | Sale lines | **`unit_cost_at_sale` 4dp**, `unit_price`, `cogs_line_total` |
| `sale_returns` | Customer returns | `total_amount` and `cogs_amount` |
| `sale_return_items` | Return lines | Price and cost copied from the sale line |
| `expenses` | Operating costs | `expense_category_id`, `amount`, `expense_date` |
| `expense_categories` | Expense grouping | `name` unique |
| `stock_movements` | **The ledger** | Signed `quantity`, `quantity_after`, `reference_type`, `reference_id`, `reason` |
| `settings` | Store configuration | Key/value, so a new setting needs no migration |

### `sale_items.unit_cost_at_sale` — the most important column

It is why an old sale still reports the profit it earned after a product's cost changes.
Every report reads it; nothing recomputes a historical cost from `products.cost_price`.

### `stock_movements.type` enum

```
OPENING_STOCK · PURCHASE · SALE · SALE_RETURN · PURCHASE_RETURN · ADJUSTMENT_IN · ADJUSTMENT_OUT
```

`quantity` is **signed**: positive is stock in, negative is stock out. Summing the ledger for
a product reproduces its on-hand quantity — an invariant the end-to-end suite asserts for
every product.

### Relationships and referential actions

```
categories ─1:N─▶ products ─1:N─▶ product_images            CASCADE
                     ├─1:N─▶ purchase_items                 RESTRICT
                     ├─1:N─▶ purchase_return_items          RESTRICT
                     ├─1:N─▶ sale_items                     RESTRICT
                     ├─1:N─▶ sale_return_items              RESTRICT
                     └─1:N─▶ stock_movements                RESTRICT

suppliers ─1:N─▶ purchases ─1:N─▶ purchase_items             CASCADE
suppliers ─1:N─▶ purchase_returns ─1:N─▶ purchase_return_items CASCADE
purchases ─1:N─▶ purchase_returns                            RESTRICT (nullable)

sales ─1:N─▶ sale_items                                      CASCADE
sales ─1:N─▶ sale_returns                                    RESTRICT (nullable)
sale_returns ─1:N─▶ sale_return_items                        CASCADE

expense_categories ─1:N─▶ expenses                           RESTRICT
```

**`CASCADE` only where a child is meaningless without its parent** — a line item, an image.

**`RESTRICT` wherever a record appears on a financial document.** A product, supplier or
category that history points at cannot be deleted. The service refuses first with an
actionable message; the constraint is the database-level backstop.

### Indexes

Deliberately chosen, not applied to every column:

| Table | Index | Serves |
|---|---|---|
| `products` | `slug`, `category_id`, `is_active`, `stock_quantity`, `name` | Public lookup by slug, catalogue filters, low-stock sort, search |
| `product_images` | `(product_id, sort_order)` | Ordered gallery fetch |
| `purchases` | `purchase_date`, `supplier_id` | Date-range and supplier reports |
| `purchase_items` | `purchase_id`, `product_id` | "When did I last buy this?" |
| `sales` | `sale_date` | Sales reports |
| `sale_items` | `sale_id`, `product_id` | "What have I ever sold of this?" |
| `expenses` | `expense_date`, `expense_category_id` | Expense reports |
| `stock_movements` | `(product_id, created_at)`, `created_at`, `(reference_type, reference_id)`, `type` | Product history, date reports, tracing a document's movements, type grouping |
| `suppliers` | `is_active`, `name` | Picker and search |

### `settings` is key/value

Adding a setting never needs a migration. The trade-off — untyped reads — is resolved in
exactly one place (`settings.service.ts`), and the **public** projection is built from an
allow-list of keys, so a future private setting cannot leak through a missing deny-list
entry.

---

## Business rules

The domain rules the schema and services exist to enforce. Read this before changing any
calculation.

### The shop

One owner. **No employees, no roles, no permissions.** Customers never have accounts — they
browse anonymously and order on WhatsApp. Every payment is cash, taken in the shop or on
delivery.

Consequences that shape everything else: *"who may do this?"* has one answer, so there is no
permission system to design; a sale has no customer attached, because the WhatsApp
conversation is the customer record; and there is no accounts payable or receivable, because
nothing is owed to or by the shop in this system.

**"Capital" means one thing here:** the cost value of the stock on the shelf. There is no
owner-equity, cash-drawer or opening-balance concept.

### Stock

**The ledger is the truth.** Every quantity change writes a `stock_movements` row.
`products.stock_quantity` is a denormalised projection written in the same transaction, so it
cannot disagree. The invariant — for every product, the cached quantity equals the sum of its
movements — is asserted by the end-to-end suite.

**Stock changes from exactly five things:** opening stock at product creation, a purchase, a
purchase return, a sale, a sales return — plus a counted adjustment. Nothing else. Editing a
product never touches its quantity, not even its price or its reorder level.

**Stock can never go negative.** A decrease is a conditional atomic update; two simultaneous
sales of the last item cannot both succeed.

**A physical count is entered as what was counted**, not as a difference — you look at the
shelf and type the number. A count that matches the system is refused rather than logged, so
the ledger is not filled with no-ops. A reason is required.

### Costing — weighted average

```
newAverage = (onHand × currentAverage + received × unitCost)
             ───────────────────────────────────────────
                        onHand + received
```

Two edge cases that matter in a real shop:

- **On hand is zero** (sold out, or history corrected): the previous average describes stock
  that no longer exists, so the incoming cost *becomes* the basis. Blending it would mean that
  selling out and restocking corrupted the cost.
- **Nothing is arriving**: the basis is unchanged.

**Returns do not move the average.** Goods leave at the average they were carried at, so the
cost of what remains is unaffected. Recomputing from the original invoice price would make the
valuation depend on the order returns happened to arrive in.

**A later cost change never rewrites an earlier sale.** Each sale line stores
`unit_cost_at_sale` and `cogs_line_total`, captured inside the sale's transaction. Every report
reads those columns, never `products.cost_price`. The new cost applies to what is on the shelf
and to future sales only.

### Profit

```
  gross sales            Σ sales.total_amount
− sales returns          Σ sale_returns.total_amount
──────────────────────────────────────────────
= net sales
− cost of goods sold     Σ sale_items.cogs_line_total
                         − Σ sale_return_items.cogs_line_total
──────────────────────────────────────────────
= gross profit
− operating expenses     Σ expenses.amount
──────────────────────────────────────────────
= net profit
```

Returns are netted out of **both** revenue and cost, because a returned item earned no revenue
and carried no cost. Subtracting returned revenue while keeping the returned goods' cost would
understate gross profit by exactly the cost of everything that came back — and would make the
sales report disagree with the profit report for the same period.

Net profit is **not** a cash balance, and is not called one. Buying stock is not an expense: it
converts cash into goods, and the cost only becomes an expense when the goods are sold.

**Inventory value is at cost**, never at selling price — it is money already spent. The
inventory report also shows a retail value and the difference, labelled "potential gross
profit", with the assumption stated: it holds only if everything sells.

### Documents are append-only

Sales and purchases have **no edit and no delete**. A purchase is a cash payment that already
happened; rewriting it would silently change the weighted average cost of everything bought
afterwards. A mistake is corrected by recording a return, which leaves both documents visible.

Expenses are the exception — an expense affects no stock and nothing was derived from it, so a
typo'd rent payment can be corrected or deleted.

**Returns are separate documents** with their own date, reason and lines; the original is never
mutated.

- A **sales return** increases stock and reverses revenue and COGS **at the figures originally
  booked** — the price charged and the cost captured at the time. Refunding at today's cost
  would change the profit of an old sale.
- A **purchase return** decreases stock at the cost actually paid on that purchase line, and
  cannot exceed what was bought minus what has already gone back, so the same carton cannot be
  returned twice.
- Returning goods that have already been sold is refused, with a message saying why: you cannot
  send back what is no longer there.

### Deletion policy — deactivate, do not destroy

| Record | Rule |
|---|---|
| Product with purchases, sales or returns | Cannot be deleted — deactivate it. It leaves the storefront and new sales, and stays in the reports. |
| Product with only its own opening stock or adjustments | Can be deleted; its movements go with it, since nothing else refers to it. |
| Category holding products | Cannot be deleted. Move or deactivate them first. |
| Supplier with purchases | Cannot be deleted; those records point at it. |
| Expense category in use | Cannot be deleted. |
| Expense | Can be deleted. |

Enforced twice: the service refuses first with an explanation the owner can act on, and
`onDelete: Restrict` on the foreign keys is the database-level backstop.

Deactivating a product removes it from the storefront **and** from the public product API. It
is not merely hidden in the UI.

### Edge cases handled deliberately

| Case | Behaviour |
|---|---|
| Selling more than is in stock | Refused, naming the available quantity; nothing is written |
| Zero, negative or fractional quantity | Refused by validation before the service runs |
| The same product on two lines of one document | Refused — two lines at different costs are not the same as one averaged line |
| A document whose second line fails | The whole transaction rolls back; the first line is not applied |
| An adjustment that changes nothing | Refused, so the ledger is not filled with no-ops |
| An adjustment with no reason | Refused |
| A blank SKU | Stored as `NULL`. Two products without a code must coexist — storing `""` would collide on the unique index |
| Blank optional text | Normalised to `NULL`, never stored as an empty string |
| Renaming a product | Its slug follows the new name; the product URL follows the product |
| Changing a selling price | Affects future sales only; historical lines keep the price charged |
| A product deactivated mid-sale | The sale is refused; deactivated products cannot be sold |
| Concurrent sale and adjustment on one product | Serialised by row locks; the conditional decrement is the final guard |

---

## Migrations

The history in `prisma/migrations/` is the only way the schema changes. Never edit the
database by hand: a hand edit is invisible to the next environment.

| Command | What it does |
|---|---|
| `npm run db:migrate` | `prisma migrate dev` — creates a migration from schema changes and applies it (development) |
| `npm run db:deploy` | `prisma migrate deploy` — applies committed migrations (**production**) |
| `npm run db:reset` | `prisma migrate reset --force` — **drops everything** and replays migrations, then seeds. Development only. |
| `npm run db:push` | `prisma db push` — prototype only; bypasses migration history |

`prisma.config.ts` points the CLI at `prisma/schema.prisma`, supplies the datasource URL and
registers the seed command.

---

## Seeds

```bash
npm run db:seed
```

`prisma/seed.ts` creates:

- one **admin** account, from `ADMIN_USERNAME` / `ADMIN_PASSWORD`, with a bcrypt hash
- **6 categories** — قواطع كهربائية, كابلات وأسلاك, مفاتيح ومقابس, إنارة, صحية وسباكة,
  أدوات وملحقات
- **3 suppliers**
- **7 expense categories** — إيجار, كهرباء, ماء, إنترنت, نقل, صيانة, أخرى
- **14 products**, each with opening stock recorded as an `OPENING_STOCK` movement
- **2 purchases**, which increase stock and recalculate weighted average cost
- **6 sales**, each capturing the cost of goods at the moment of sale
- **5 expenses**

### Two deliberate design points

**It runs the real services**, not raw inserts. Weighted average costs are genuinely
calculated, stock movements are genuinely written, and sale lines genuinely carry the cost
that applied when the goods left. Practically: a successful seed is a smoke test of the
whole business layer.

**It refuses to run against a database that already holds products**, so it can never
overwrite a real shop's records. It also leaves the WhatsApp number **blank** on purpose —
a placeholder number would send real customer enquiries nowhere. Set it in Admin → Settings.

The seed leaves the catalogue with one product out of stock and one below its reorder level,
so those screens and the dashboard's "needs attention" card have content.

---

## Authentication

Admin sessions are a **JWT in an HttpOnly cookie**. There is no `localStorage`, no
`Authorization: Bearer` support, and no way for client JavaScript to read the token.

### The flow, step by step

| # | Step | Handled by |
|---|---|---|
| 1 | `POST /api/admin/auth/login` | `AuthController.login` |
| 2 | Rate limit: N attempts per IP per window | `ThrottlerGuard` (`@UseGuards` on this route only) |
| 3 | Validate body shape | `LoginDto` + global `ValidationPipe` |
| 4 | Look up the admin by normalised username | `AuthService.validateCredentials` |
| 5 | Verify the password with `bcrypt.compare` — **against a dummy hash when no account matched**, so a missing username and a wrong password take the same time | `AuthService` |
| 6 | Reject with one generic message and status for every failure | `UnauthorizedException('اسم المستخدم أو كلمة المرور غير صحيحة')` |
| 7 | Sign a JWT `{ sub, username }` | `AuthService.issueSession` via `JwtService` |
| 8 | Set the HttpOnly session cookie **and** the readable CSRF cookie | `AuthController.writeSessionCookies` |
| 9 | Record `lastLoginAt` | `AuthService.recordLogin` |
| 10 | Return the profile — never the hash | `AdminProfile` |
| 11 | Later requests: cookie → strategy → `req.user` | `AdminJwtStrategy.validate` |
| 12 | Authorization decision | `AdminAuthGuard` (global) |
| 13 | Logout clears both cookies | `AuthController.logout` |

### No refresh token

There is no refresh-token flow, deliberately. One account, a seven-day session, and a
re-login is trivial. A refresh-token dance would add a rotation surface, a second cookie and
a revocation list to solve a problem this shop does not have. The session lifetime is the
setting: `JWT_EXPIRES_IN`, and the cookie's `Max-Age` derives from it so the two cannot
disagree.

---

## JWT

- Signed HS256 with `JWT_SECRET` (≥32 chars, placeholder values rejected at boot).
- Payload carries only `sub` (the admin id) and `username`. **No roles, no permissions** —
  authorization here is binary, so the token has nothing else to describe.
- Lifetime from `JWT_EXPIRES_IN` (default `7d`); `ignoreExpiration: false`.
- Verified by `AdminJwtStrategy` (`src/auth/strategies/admin-jwt.strategy.ts`), which reads
  the token **only** from the cookie via a custom `ExtractJwt.fromExtractors` — there is no
  header extractor, so the token cannot be handed to client JavaScript.
- `validate()` **re-reads the admin from the database**, so deactivating the account takes
  effect immediately instead of when a cookie happens to expire.

A signature proves the token was issued by us; it does not prove the account still exists.
That is why the extra lookup is there.

---

## HTTP-only cookies

Two cookies are set on login:

| Cookie | `HttpOnly` | Purpose |
|---|---|---|
| `admin_session` | **yes** | The session JWT. Unreadable by JavaScript, so an XSS bug cannot exfiltrate a session. |
| `admin_csrf` | **no** | The double-submit CSRF token. Must be readable — the client echoes it in a header. It grants no authority on its own. |

Settings (`src/auth/auth.controller.ts`):

| Option | Value | Reason |
|---|---|---|
| `httpOnly` | `true` for the session, `false` for CSRF | As above |
| `secure` | `COOKIE_SECURE`, defaulting to `NODE_ENV === 'production'` | Never sent over plain HTTP in production |
| `sameSite` | `'lax'` | Withheld from cross-site POSTs; `Strict` would drop the cookie on the first navigation after a bookmark and bounce the owner to login for no security gain |
| `path` | `'/'` | One cookie, no path confusion |
| `maxAge` | derived from `JWT_EXPIRES_IN` | Session and cookie expire together |

**`SameSite=Lax` works because the two apps are same-site.** `shop.com` + `api.shop.com`
share a registrable domain, as do two ports on `localhost`. Deploying them on genuinely
different sites would require `SameSite=None; Secure`, which weakens the CSRF posture and
makes the CSRF token load-bearing rather than a second net.

Logout calls `clearCookie` with **matching options** — a mismatch leaves the cookie in place.

---

## Authorization / RBAC

**There is no RBAC, and that is the design.** One owner, one account, no employees. Roles
would be a system with exactly one row.

What replaces it is a global default-deny guard:

```
AdminAuthGuard   registered as APP_GUARD in app.module.ts
  ├─ handler or class marked @Public()?  → allow
  └─ otherwise                            → verify the cookie, or 401
```

Because it is global, **a new endpoint is protected unless someone explicitly marks it
`@Public()`**. Forgetting to secure a route is impossible; leaving one open is a deliberate,
reviewable act. The complete unauthenticated surface is one grep:

```bash
grep -rn '@Public()' src/
```

Every hit is under `public/` or the auth controller, plus `health`.

---

## Public API

`/api/public/*` — no authentication, and **no write endpoints at all**. That is the
structural guarantee that a customer action cannot move stock.

- `GET /api/public/settings` — store name, contact details, WhatsApp number, currency
- `GET /api/public/categories` — active categories with active product counts
- `GET /api/public/categories/:slug`
- `GET /api/public/products` — search, category filter, sort, pagination
- `GET /api/public/products/:slug`
- `GET /api/public/products/sitemap` — slugs and last-modified dates, capped at 5,000

**What is never published:** `costPrice`, `stockQuantity`, `minimumStock`, supplier data,
purchases, movements, any total, any profit figure.

Enforcement is structural, not conditional. `public-products.service.ts` has its own
`select` that names only publishable fields — `costPrice` is not in any query it runs, so it
cannot be leaked by forgetting to strip it. Availability is published as a coarse label
(`available` / `out_of_stock`) derived server-side; the unit count is never sent.

---

## Admin API

`/api/admin/*` — every route requires a valid session cookie, and every mutating route also
requires the CSRF token and an allowed Origin.

| Area | Endpoints |
|---|---|
| Auth | `POST /auth/login`, `POST /auth/logout`, `GET /auth/me`, `PATCH /auth/profile` (own username / password only) |
| Settings | `GET /settings`, `PATCH /settings` |
| Categories | list, `options`, detail, create, update, delete |
| Products | list, `options`, detail, create, update, delete, images (add / reorder / update / delete) |
| Uploads | `POST /uploads/image` (multipart) |
| Inventory | `GET /inventory`, `GET /inventory/summary`, `GET /inventory/movements`, `POST /inventory/adjustments`, `GET /inventory/:productId` |
| Suppliers | list, `options`, detail, create, update, delete |
| Purchases | list, detail, create, `POST /:id/returns`, `GET /returns`, `GET /returns/:returnId` |
| Sales | list, detail, create, `POST /:id/returns`, `GET /returns`, `GET /returns/:returnId` |
| Expenses | list, detail, create, update, delete, category list/create/update/delete |
| Reports | `dashboard`, `profit`, `sales`, `purchases`, `inventory`, `expenses` |

Static path segments are declared **before** their `:id` siblings (`options`, `summary`,
`returns`, `movements`, `adjustments`), so those URLs resolve to the list endpoints rather
than being parsed as an id — which would otherwise produce a 400 from `ParseUUIDPipe`.

---

## API structure

**Success envelope** — every 2xx response, without exception:

```json
{ "success": true, "message": "Product created successfully", "data": {} }
```

**Error envelope** — every failure:

```json
{
  "success": false,
  "statusCode": 400,
  "message": "فشل التحقق من صحة البيانات",
  "errors": { "sellingPrice": ["سعر البيع غير صالح"] },
  "path": "/api/admin/products",
  "timestamp": "2026-09-16T11:14:16.947Z"
}
```

> Every message the API can return to a browser — validation constraints, business rules and
> the seeded catalogue copy — is written in Arabic, because the frontend renders `message` and
> `errors` verbatim. Comments, logs and the Swagger description stay in English: they are for
> developers, not for the shop owner.

`errors` is present only for validation failures, keyed by the request path of the failing
field — which is exactly what a form needs to highlight the right input.

**Status codes:** 200/201 success · 400 validation or malformed id · 401 no/expired session ·
403 bad Origin or CSRF token · 404 not found · 409 a business rule refused it · 429 rate
limited · 502/503 a dependency failed.

**Money is a decimal string** (`"12.50"`), never a float.

**Pagination:** `?page=&pageSize=` on collections that can grow (admin max 100, public max
48), answered with `{ items, meta: { page, pageSize, total, totalPages, hasNextPage,
hasPreviousPage } }`.

**Dates:** ranges are ISO-8601 **instants** supplied by the client. The API never interprets
a calendar date, because it does not know the owner's timezone. The one exception is the
dashboard chart, where the client sends `utcOffsetMinutes` so rows bucket into the shop's
local days rather than UTC days.

**Unknown fields are rejected** (`forbidNonWhitelisted`), so sending `unitCostAtSale` to the
sales endpoint is a 400 rather than a silent no-op.

**Swagger** is mounted at `/api/docs` when `NODE_ENV !== 'production'`, with cookie auth
documented so endpoints can be tried from the UI. It is disabled in production because it
publishes the exact shape of every admin endpoint to anyone who guesses the URL.

---

## Running in development

```bash
# 1. configure
cp .env.example .env      # then set DATABASE_URL, JWT_SECRET, CORS_ORIGINS,
                          # ADMIN_USERNAME, ADMIN_PASSWORD

# 2. database
npm run db:migrate        # create the tables
npm run db:seed           # one admin + sample catalogue and history

# 3. run
npm run start:dev         # watch mode → http://localhost:3001/api
```

- API base: `http://localhost:3001/api`
- Swagger: `http://localhost:3001/api/docs`
- Health: `http://localhost:3001/api/health`

The startup log prints the port, the environment, the docs URL and the allowed CORS
origins — the four things worth confirming after a configuration change.

---

## Production build and start

```bash
npm ci
npm run build             # prebuild removes dist, then nest build
npm run db:deploy         # apply committed migrations (never db:reset)
npm run start:prod        # node dist/main
```

Set on the host: `NODE_ENV=production`, `DATABASE_URL`, `JWT_SECRET`, `CORS_ORIGINS`,
`ADMIN_USERNAME`, `ADMIN_PASSWORD`, and any Cloudinary keys. `NODE_ENV=production` makes the
session cookie `Secure` and disables Swagger.

> `npm run build` runs `rimraf dist` first, and `tsconfig.build.json` sets
> `incremental: false`. That is deliberate: build info inside `dist` can survive a partially
> locked delete (a dev server holding files open on Windows), and the next build would then
> believe it was up to date and emit an incomplete bundle. A production build should always
> be a full build.

---

## Important commands

| Command | What it does |
|---|---|
| `npm run start:dev` | Watch mode |
| `npm run start` | Start once, no watch |
| `npm run build` / `npm run start:prod` | Production build and run |
| `npm run typecheck` | `tsc --noEmit` |
| `npm run lint` / `npm run lint:fix` | ESLint over `src`, `prisma`, `test` |
| `npm run format` | Prettier |
| `npm test` | Jest unit tests — **no database needed** |
| `npm run test:watch` / `test:cov` | Watch / coverage |
| `npm run test:e2e` | End-to-end tests against `store_test` |
| `npm run db:test:setup` | Create and migrate the test database |
| `npm run verify:api` | 45 live checks against a running API — auth, CSRF, CORS, money, stock |
| `npm run db:migrate` / `db:deploy` / `db:reset` / `db:push` | Migrations |
| `npm run db:seed` | Seed (refuses if products exist) |
| `npm run db:generate` | Regenerate the Prisma client |
| `npm run db:studio` | Prisma Studio, a data browser |

### Tests

| Suite | Count | Needs a database |
|---|---|---|
| Unit (`npm test`) | 95 | no |
| End-to-end (`npm run test:e2e`) | 81 | yes — `store_test` |

The unit tests cover `money.util` (weighted average cost, rounding, the COGS and profit
identities), `slug.util`, `stock-status.util`, `env.util`, `env.validation`,
`money.decorator` / `quantity.decorator`, `username.util` and `CsrfGuard`.

The end-to-end suite covers the full business chain — opening stock, purchase with WAC
recalculation, sale with cost capture, overselling, cost-change immutability, expenses,
returns, adjustments, deactivation policy — plus the security boundary: 401s, tampered and
forged tokens, CSRF refusal, CORS, field-level validation, and the ledger invariant asserted
for every product.

`npm run verify:api` complements them against a **running** server; `test/jest-e2e.json`
runs the suites in-band (`--runInBand`) because they share one database.

### Running both applications from the repository root

The repository root has a `package.json` with aggregate scripts, so you do not have to `cd`
between the two projects:

| From the repository root | Effect |
|---|---|
| `npm run install:all` | Install backend and frontend |
| `npm run dev:backend` / `npm run dev:frontend` | Start either app |
| `npm run build` | Build both |
| `npm run typecheck` | Type-check both |
| `npm test` / `npm run test:e2e` | Backend unit / end-to-end tests |
| `npm run lint` | Lint the backend (the frontend has no ESLint script — see its README) |
| `npm run db:migrate` / `db:seed` / `db:studio` / `db:reset` | Database tasks |

Each of these is a thin wrapper around `npm --prefix <app> run <script>`; the per-app commands
below are the ones that actually matter when something goes wrong.

---

## Troubleshooting

| Symptom | Cause |
|---|---|
| `FATAL: invalid environment configuration` | A required variable is missing or malformed. The message lists every problem at once. |
| `JWT_SECRET contains a placeholder-looking word` | The validator rejects human-readable secrets. Generate a random one with the `crypto` command above. |
| `CORS_ORIGINS must not contain "*"` | A wildcard cannot be combined with credentialed requests; list exact origins. |
| `Can't reach database server` | PostgreSQL is not running, or `DATABASE_URL` is wrong. |
| `P1000` / authentication failure | Wrong database username or password in `DATABASE_URL`. |
| Login succeeds but every admin request is 401 | The frontend and API are on different *sites*, so the `SameSite=Lax` cookie is not sent. Put them on the same registrable domain — see [HTTP-only cookies](#http-only-cookies). |
| Every write returns 403 | The CSRF cookie is missing. Reload the admin; `GET /admin/auth/me` re-issues it. |
| `429 Too Many Requests` on login | Rate limited. Wait for `THROTTLE_LOGIN_TTL_SECONDS`, or raise `THROTTLE_LOGIN_LIMIT`. |
| `Cannot find module '.../dist/main'` | `dist` is incomplete. `npm run build` (which cleans first). |
| Image upload returns 503 | Cloudinary is not configured. Set all three `CLOUDINARY_*` variables, or attach images by URL. |
| `prisma migrate reset` refuses to run | It is destructive and requires explicit consent. Run it yourself when you mean it. |

---

## Deployment

The production backend runs on **Render Free in Frankfurt**. Follow
[the Render deployment runbook](docs/RENDER-DEPLOYMENT.md) for CI, production
configuration, release verification and rollback. Render uses the existing Dockerfile
and deploys the intended published commit after CI checks pass.

Database schema changes are a **separate reviewed operation** with appropriate backup
and recovery checks. `npm run db:deploy` applies approved migrations; it is not a step
in a routine Render release or a host migration that preserves the existing schema.

### Historical manual-host instructions

The former generic instructions below are retained as historical evidence. Use the
Render runbook for current production releases.

1. Set every environment variable on the host (never commit them).
2. `npm ci && npm run build`
3. `npm run db:deploy`
4. `npm run start:prod`

**Terminate TLS in front of the API** and set `NODE_ENV=production` so the session cookie is
`Secure`.

**Put the API on a subdomain of the same registrable domain as the frontend**
(`api.shop.com` beside `www.shop.com`). This is not cosmetic — the `SameSite=Lax` session
cookie is only sent on same-site requests.

**Set `CORS_ORIGINS` to the exact production origin.** A wildcard is rejected at boot.

**Behind a reverse proxy**, login rate limiting keys on the client IP. Without `trust proxy`
configured, every request appears to come from the proxy and shares one limit; configure the
proxy to forward the real address.

**Back up `store_db` on a schedule.** It holds the only copy of the sales, purchases and
stock history; everything else can be rebuilt.

---

## Security notes

Implemented and covered by tests:

- **HttpOnly session cookie** — the token is unreadable by JavaScript, and no
  `Authorization` extractor exists, so it cannot be handed to the client.
- **CSRF, three layers** — `SameSite=Lax`, an Origin allow-list on every mutating request,
  and a double-submit token compared in constant time.
- **Default-deny authorization** — `AdminAuthGuard` is global.
- **Login hardening** — bcrypt at cost 12; identical message, status *and timing* for an
  unknown user and a wrong password; rate limited.
- **Strict CORS** — exact allow-list, credentials enabled, never a wildcard. A look-alike
  origin (`localhost:3000.evil.example.com`) is not permitted.
- **Validation at the edge** — `whitelist` + `forbidNonWhitelisted` + custom money and
  quantity validators that reject `NaN`, `Infinity`, exponent notation, negatives and
  excessive decimal places.
- **Security headers** via helmet; `X-Powered-By` removed.
- **Request size limits** — 1 MB JSON/urlencoded bodies; uploads capped at 5 MB and
  content-type checked (not the file extension).
- **SQL injection** — all access goes through Prisma; the few raw queries interpolate only
  literals written in this repository, never request values.
- **No secrets in logs** — Prisma is configured to log warnings and errors only; query
  parameters (which contain prices, supplier names and notes) are never logged.
- **Secrets out of source control** — `.gitignore` excludes `.env` and every variant except
  the `.env.example` templates.
- **Safe error responses** — one shape, no stack traces, no raw Prisma messages.
- **Financial integrity** — decimal-safe money, transactional stock operations, a
  non-negative stock guarantee, and immutable historical cost.
