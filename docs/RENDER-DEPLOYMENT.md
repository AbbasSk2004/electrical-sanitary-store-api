# Skaiki Store: Render Free deployment

## Current status

Prepared locally on November 18, 2026. Production migration is **PENDING VERIFICATION**. This document does not certify a Render deployment or authorize Cloud Run retirement before acceptance. The operator has not committed or pushed either repository, as instructed by the owner.

Backend base commit: `5e9f0add10864b7b7a2c2c733fd2826d63faef40`. Frontend base commit: `402e49ac09864748953d78f9c7a218a28522037a`. The readiness and 24-hour cache changes require new owner-published commits before a Git-backed deployment can contain them.

## Service and cost constraints

| Setting | Required value |
| --- | --- |
| Name | `skaiki-store-backend` |
| Source | `AbbasSk2004/store-backend`, branch `main` |
| Runtime | Docker, existing `Dockerfile`, repository-root context |
| Region | Frankfurt (EU Central) |
| Compute | **Free**, $0/month, 0.1 CPU, 512 MB RAM |
| Instances | One; Free does not support scaling |
| Auto-Deploy | **After CI Checks Pass** (owner's updated instruction) |
| Health Check Path | `/api/ready` |
| Pre-deploy command | Empty; never run migrations for this host change |
| Persistent disk / workers / paid products | None |

The creation form defaults to paid compute: explicitly select **Free** and verify the $0 total before submission. Do not add a card, start a trial, or upgrade to resolve performance issues.

The authenticated Render workspace billing page showed Hobby, no card on file, $0 accrued/projected charges, five existing services, **144.42/750 shared Free instance hours** used and **77 MB/5 GB shared bandwidth** used on November 18, 2026. Pipeline usage was 0/500 minutes. These are point-in-time observations, not reserved capacity. Recheck before deployment and periodically thereafter. Existing services compete for the same allowance. A continuously awake service consumes about 720 hours in a 30-day month and 744 hours in a 31-day month.

Free services sleep after approximately 15 minutes without inbound traffic. A request to a sleeping backend may take around one minute to wake it. This can affect uncached catalog reads, searches and sign-in; application/proxy deadlines can expire first. Test actual cold requests before cutover. Do not add keepalive jobs or an HTTP monitor that keeps the backend awake. Preserve the existing PostgreSQL TCP monitor and database keepawake workflow. They have different targets and do not justify pinging Render. If Free resources or allowances cannot support this application, retain Cloud Run and report the limitation.

## Runtime and private environment

Use the existing multi-stage Node 22 Dockerfile. It generates Prisma, builds Nest, installs production dependencies and runs as a non-root user. Nest already listens using `PORT` with host `0.0.0.0`; shutdown hooks disconnect Prisma. Uploaded images remain in Cloudinary.

Copy configuration from the actual working Cloud Run revision securely. Local `.env.production` contains placeholders and is not authoritative. Preserve the existing production variables, including JWT, cookie/CSRF configuration, Cloudinary and catalog revalidation. Do not include secrets in Git, terminal output or screenshots.

| Variable | Migration rule |
| --- | --- |
| `NODE_ENV` | `production` |
| `PORT` | Let Render provide its port |
| `HOST` | `0.0.0.0` if explicitly configured |
| `DATABASE_URL` | Same Aiven PostgreSQL host, port, credentials and `defaultdb`; retain `sslmode=verify-full` |
| `DATABASE_SSL_CA_PEM` | Existing Aiven CA with actual newlines; preferred over a workstation-specific file path |
| `DATABASE_SSL_CA_FILE` | Leave unset when using inline PEM; otherwise use a reviewed Render secret-file path |
| `DATABASE_POOL_SIZE` | `5` |
| `DATABASE_POOL_MIN_IDLE` | `0` |
| `CORS_ORIGINS` | Preserve required origins, including exactly `https://skaiki-store.vercel.app` |
| `REVALIDATE_URL` | Existing `https://skaiki-store.vercel.app/api/revalidate` |
| `REVALIDATE_SECRET` | Preserve existing value; same secret on Vercel |
| JWT, cookies, Cloudinary and other existing variables | Preserve actual production values |

The PostgreSQL driver verifies the CA and hostname (`rejectUnauthorized: true`, default hostname verification). Never set permissive TLS options. Keep Aiven project `abbasskaiki404-2f0c`, service `store-postgresql`, Amsterdam, Free-1-1gb unchanged. Inspect its existing network restrictions; if an allowlist is required, use the actual Render outbound ranges. Do not open access to `0.0.0.0/0`. Never change the shared MySQL service `mysql-24062147`.

`GET /api/ready` performs `SELECT 1` in a transaction containing no business writes. It returns 200 only when the query succeeds and 503 otherwise. Acquisition/execution budgets are 1/2 seconds with a 3-second outer response deadline. Overlapping probes share one pending query to avoid consuming the entire five-connection pool during an outage. `/api/health` keeps its previous response contract, including HTTP 200 with a degraded body.

## Publish and deploy future backend releases

1. Make local changes in `E:\Work\Coding\system\backend`. Review the working tree and preserve unrelated owner changes.
2. Run relevant checks: `npm run typecheck`, `npm run lint`, `npm test -- --runInBand`, and `npm run build`. Database-mutating tests belong on a disposable test database.
3. **The owner** reviews, commits and pushes the intended files to GitHub, including `.github/workflows/ci.yml`. Record the full SHA and verify it exists on `main`. The agent does not commit or push under the workspace instructions.
4. Open the Render service and confirm **Free**, Frankfurt, one instance, `/api/ready`, and **Auto-Deploy → After CI Checks Pass**. Recheck workspace allowances.
5. The `Backend CI` workflow runs on pushes and pull requests targeting `main`. It generates Prisma without connecting to a database, checks types/lint, runs unit tests and builds Nest. Verify that the check for the intended SHA succeeds; a pending or failed check must not qualify the release.
6. Render automatically deploys the published `main` commit after its eligible CI checks pass. Watch the deployment selected for that exact SHA. Initial creation or manual deployment is an explicit deployment and must be preceded by reviewing that commit's successful CI; do not use manual deploy to bypass a failed gate. Do not change the database schema or run a pre-deploy migration.
7. Inspect build/startup logs. Confirm generated Prisma runtime availability, successful DB initialization and absence of crashes; never publish raw secrets from logs.
8. Record service ID, exact public URL, deployment ID, resolved SHA, region, plan, and start/ready times. Verify the deployed SHA in Render's deployment details.
9. Verify `/api/ready` returns 200 with database connected. Test real strict-TLS `SELECT 1`, public API, CORS and appropriate protected reads.
10. Verify production catalog and authentication through Vercel, then review runtime errors and resource metrics.
11. For a bad release, manually deploy the previous known-good published commit (or use Render's rollback control if available on the current plan). Verify its SHA/readiness and repeat smoke checks. A code rollback does not undo database writes or schema changes. Follow up by reverting the bad code on `main` through CI so a later automatic deployment does not reintroduce it. Preserve **After CI Checks Pass** as the normal deployment setting.

Render deploys only when at least one CI check exists and none fails. Its GitHub integration also treats `neutral` and `skipped` conclusions as passed. The release verification job therefore has no path filters or conditional job skip: all its verification steps must run for `main`. Inspect the actual `Backend CI` result rather than interpreting a skipped unrelated backup job as proof of release testing. Deploying a specific commit through the Render dashboard disables automatic deploys; after recovery, explicitly restore **After CI Checks Pass** and verify the intended `main` state.

Do not run `scripts/verify-api.mjs` against production: it creates products, categories, sales, purchases, returns, expenses and inventory adjustments.

## Frontend cutover

Keep Vercel project/domain `https://skaiki-store.vercel.app`. First deploy and verify Render while Cloud Run still serves all existing traffic. Only then change the Vercel production variables:

- `NEXT_PUBLIC_API_URL`: exact verified Render origin, without `/api`.
- `NEXT_PUBLIC_BACKEND_URL`: the same Render origin; used by the same-origin backend proxy for browser admin requests.
- `NEXT_PUBLIC_AUTH_API_URL`: empty for the existing same-origin `/api/admin/*` authentication proxy. Inspect the actual production configuration before applying.
- `NEXT_PUBLIC_SITE_URL`: retain `https://skaiki-store.vercel.app`.
- `REVALIDATE_SECRET`: preserve unchanged.

Publish the reviewed frontend commit from `E:\Work\Coding\system\frontend` and deploy it in the existing Vercel project. Redeploying an old commit changes neither its cache code nor its revalidation policy. Environment changes require a fresh build. Verify actual browser requests/proxy behavior and deployed configuration, not only Vercel's Ready badge. Login, `/auth/me` and logout are the implemented session lifecycle; this application has no separate refresh-token endpoint. `/auth/me` can restore the CSRF cookie without issuing a new login token.

The same-origin frontend proxy does not set an explicit upstream timeout. Its effective hosting/request limits and user-visible behavior still need a real idle/cold authentication and uncached-request test against Render. Do not silently bypass acceptance, invent a keepalive, or upgrade if this fails.

## Public cache policy and invalidation

Next.js installed version at inspection: 16.3.5. Cache Components are disabled; the application uses existing tagged `fetch` caching. There are no route-level `revalidate` exports, `unstable_cache`, `cacheLife`, `revalidatePath` or `updateTag` calls in this implementation.

| Shared policy in frontend `src/lib/cache/public-cache.ts` | Before | After | Tags / routes |
| --- | ---: | ---: | --- |
| `settings` | 300 s | 86400 s | Settings reads use `settings`; category reads use `categories`. Public layout/home/settings/category index/details and sitemap categories |
| `catalogue` | 60 s | 86400 s | Product reads use `products`; listing, search/category/pagination data and product detail |
| `sitemap` | 3600 s | 86400 s | Sitemap product-entry fetch uses `products`; XML route also reads tagged category data |

The full frontend inventory is in `frontend/README.md`. Public fetch helpers reuse the centralized policies; their tags and fetch paths are preserved. Routes consuming `searchParams` remain dynamic. Product detail remains dynamically rendered with cached public data. Auth, sessions, admin reports, carts and mutations do not inherit the 24-hour policy.

The existing flow is: successful admin mutation → backend interceptor → `PublicCacheService` → authenticated HTTP POST to `/api/revalidate` → `revalidateTag(tag, { expire: 0 })` → fresh data on the next relevant request. The endpoint checks `X-Revalidate-Secret` and rejects bad credentials. Expiry is immediate; it is not switched to stale-while-revalidate.

| Successful backend mutation prefix (POST/PUT/PATCH/DELETE) | Existing tags |
| --- | --- |
| `settings` | `settings` |
| `products`, including image changes | `products`, `categories` |
| `categories` | `categories`, `products` |
| `inventory`, `sales`, `purchases`, including their return descendants | `products` |

Failed mutations and unrelated/authentication requests do not invalidate catalog data. Sitemap data shares `products` and `categories`, so those invalidations include its dependencies. Backend delivery is fire-and-forget with the existing five-second timeout; preserve this behavior and report delivery failures honestly. Longer time-based cache lifetime makes operational verification of this path particularly important.

Time-based ISR is demand-driven: after 86400 seconds, a subsequent request triggers regeneration. It is not a guaranteed scheduled refresh. Real catalog mutations continue using on-demand expiry without waiting 24 hours. Safely test invalid/valid authentication and invalidation of existing non-sensitive tags; never create production products or financial records for testing. Do not claim to have waited 24 hours unless that actually happened.

## Acceptance and Cloud Run retirement

Require zero unexpected failures and complete all essential checks before retirement:

- Render Free resolved SHA, startup/readiness, strict DB TLS, resource stability and normal/cold response behavior.
- Vercel resolved deployment SHA and actual Render API/proxy origins; catalog/details/prices/availability/images/pagination/search/sitemap.
- Real authentication/session-cookie behavior, CSRF recovery, logout and protected report reads.
- Deployed 86400-second policy and authenticated product/category/sitemap invalidation, including actual Render-to-Vercel delivery; unaffected settings cache remains usable.
- Existing PostgreSQL TCP monitor, backup/restore workflow and latest successful scheduled encrypted backup remain operational.
- Search actual deployed environment/integrations for remaining dependencies on the old backend.

Record measured evidence separately from source/unit tests. A local wiring test is not proof of deployed delivery. A smoke test against Cloud Run is a baseline, not Render acceptance. Resource metrics and cold-start testing require an actual Render instance.

Until every condition passes, keep `store-backend-pg-5e9f0ad` serving 100% in Cloud Run. Record a fresh private Cloud Run service/revision export, immutable image digest, traffic/resource settings, sanitized environment-variable names and secret references under ignored `backend/backups/render-migration/`. Never put raw private configuration in this runbook.

After acceptance, delete **only** Cloud Run service `store-backend`, project `data-frame-462208-h3`, region `us-central1`, and verify it is absent. Disable the obsolete manual Cloud Build trigger `d0288be3-4bfd-4534-b827-31f56a9e02c6` (global). Preserve the project, unrelated services, build history, audit artifacts, container images, GitHub, Vercel, Aiven, B2 and UptimeRobot resources. Record deletion/disable results. The old Cloud Run release runbook remains historical evidence until successful cutover is recorded.

## References

- [Render Free services](https://render.com/docs/free)
- [Render deployments](https://render.com/docs/deploys)
- [Render health checks](https://render.com/docs/health-checks)
- [Next.js ISR](https://nextjs.org/docs/app/guides/incremental-static-regeneration)
