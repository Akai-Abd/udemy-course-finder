# Changelog

## [Unreleased]

### Security & Stability

- Enforce `ADMIN` role checks on provider mutation/scrape/test/retry endpoints (`PATCH /providers/:id`, `POST /providers/scrape`, `POST /providers/:id/test`, `POST /providers/:id/retry`) and all `/settings/:key` routes
- Validate `PATCH /users/:id/role` request body with `UpdateRoleDto` (`@IsEnum(Role)`) and add `@Max(100)` pagination bounds across courses, history, provider logs, and notifications
- Check refresh token `jti` against the token blacklist in `AuthService.refreshTokens` and blacklist logged-out sessions for the full refresh token TTL
- Tighten production CORS in `backend/src/main.ts` to strictly enforce `CORS_ORIGIN` allowlist (remove `*.vercel.app` wildcard matching)
- Replace shell `exec()` with `execFile()` and add an overlap lock in `JobsService.triggerPythonScraper()` to prevent shell interpolation issues and concurrent scraper collisions
- Neutralize CSV formula injection (`=`, `+`, `-`, `@`, `\t`, `\r`) and validate `format`/`type` export params via `ExportCoursesDto`
- Redact proxy credentials from warning logs in `scraper/src/utils/http_client.py`
- Scope `POST /courses/:id/report-expired` so admins immediately deactivate matching coupon sources while regular users submit an admin notification for review
- Replace `eval('import("@huggingface/transformers")')` in `EmbeddingsService` with native dynamic `import('@huggingface/transformers')`, gate embeddings via `ENABLE_SEMANTIC_SEARCH` (auto-disabled in SQLite mode), and lazy-load the MiniLM model on first use
- Apply `mode: 'insensitive'` for PostgreSQL keyword search and use UTC start-of-day for `timeRange=today` in `CoursesRepository`
- Forward `categoryId`, `providerId`, `language`, `expiryStatus`, and `timeRange` filters (and matching `COUNT(*)`) in `CoursesService.semanticSearch`
- Preserve live provider `lastStatus` and `lastRunAt` during `backend/prisma/seed.ts` upsert updates (new providers initialize as `IDLE`)
- Blacklist rotated refresh token JTIs in `AuthService.refreshTokens` and revoke all prior user tokens (`iat <= revokedAt`) on password change via `TokenBlacklistService.revokeUserTokens`
- Close Redis clients cleanly in `TokenBlacklistService.onModuleDestroy` and `RedisCacheService.onModuleDestroy`, log Redis blacklist lookup errors, and bypass local L1 `memoryCache` when Redis is connected
- Validate `SettingsController` keys against an allowlist (`proxies`) with `UpdateSettingDto`, mask stored proxy credentials on `GET /settings/proxies`, and preserve existing credentials when saving masked lines
- Add public `GET /health` endpoint with database ping (`200`/`503`), startup env validation (`validateEnv`), production Swagger gating (`ENABLE_SWAGGER=true`), and non-root users in `backend/Dockerfile` (`node`) and `scraper/Dockerfile` (`scraper`)

### Bug Fixes

- Wire manual scrapes (`POST /providers/scrape` and `POST /providers/:id/retry`) to GitHub Actions `workflow_dispatch` when Redis is disabled/offline and `GITHUB_DISPATCH_TOKEN` + `GITHUB_REPO` are set (optional `GITHUB_WORKFLOW_FILE`, default `scrape.yml`, and `GITHUB_WORKFLOW_REF`, default `main`), add an optional `provider` input to `.github/workflows/scrape.yml` (passed via `env:` to `--provider`), validate repo/workflow/ref inputs, update `ProvidersService` messages/logs for `gh-dispatch-` jobs, and display real backend error/success messages in `/sources` toasts
- Fix Render native-runtime manual scrape crash (`ModuleNotFoundError: No module named 'bs4'`) and the `RUNNING` race condition where only the first provider flipped to `FAILED`: `JobsService.isPythonAvailable()` now verifies required scraper imports (`bs4`, `requests`, `langdetect`, plus `psycopg2` on PostgreSQL) before accepting standalone scrapes, and `enqueueScrapeJob(..., { deferLocalStart: true })` / `startLocalScrape()` ensures `ProvidersService.triggerScrape()` and `retryProvider()` persist all `RUNNING` `Provider`/`Log` rows in parallel before launching the local subprocess
- Fix providers staying permanently stuck on `RUNNING` when manual scraping is triggered without Redis or a local Python scraper runtime: `JobsService.enqueueScrapeJob()` now checks `scraper/run_all.py` and Python binary availability (and active-run lock) and throws HTTP `503 ServiceUnavailableException` instead of returning a fake `standalone-job-id`, generates unique `standalone-<uuid>` IDs when launching locally, and marks matching `RUNNING` `Log`/`Provider` rows `FAILED` if the local subprocess exits with an error; `ProvidersService.triggerScrape()` now validates `providerId` (`404`) before enqueueing
- Fix HTTP 500 error on `GET /courses?sortBy=expiring_soon` and `GET /courses/search?sortBy=expiring_soon` (also affecting the Dashboard `Expiring Coupons` card) by replacing the invalid Prisma `{ couponSources: { _min: { expiresAt: 'asc' } } }` relation `orderBy` in `CoursesRepository` with a parameterized `WITH ranked AS (...)` CTE supporting both PostgreSQL (`$n`, `ILIKE`) and SQLite (`?`, `LIKE`, `julianday(...)`, `1`/`0`), sorting dated matching coupons earliest-first, undated/zero-source courses last (tiebroken by `created_at DESC`), and scoping earliest expiry strictly to matching coupon sources (`isActive`, `isFree`, expiry window, and `providerId` when set)
- Add missing Prisma migration (`backend/prisma/migrations/20261227150000_add_notifications/migration.sql`) for `NotificationType`, `notifications`, `notification_preferences`, and `push_subscriptions` to fix `/notifications` HTTP 500 errors on migrated PostgreSQL databases
- Fix dashboard `/courses` HTTP 400 errors by sending `sortBy: "newest"` and `sortBy: "expiring_soon"` (instead of `sort: "newest"` / `sort: "expiring"`), initializing `/courses` sort state from `?sortBy=`, and replacing silent empty-state fallbacks on Dashboard `Newest Additions` and `Expiring Coupons` cards with loading/error states and retry actions
- Fix unreadable dark-mode SVG axis ticks, cursor stroke, and dot fills in `TimeSeriesChart` by wrapping raw HSL CSS variables in `hsl(var(...))`
- Fix literal `0` badge/label rendering in `CourseCard` (`isHot` boolean coercion and `course.rating > 0` check) and course detail page (`course.rating > 0`), remove stale `(378)` label in `CourseFilters`, and scope/relabel the `/courses` hidden-count badge accurately as non-English or inactive courses
- Fix `CoursesService.semanticSearch` COUNT query parameter mismatch on PostgreSQL (removed stray `vectorSql` argument)
- Remove duplicate `triggerPythonScraper()` call in `ProvidersService.triggerScrape()`, remove fabricated `setTimeout`/`Math.random()` scraper logs/results, and wire `retryProvider()` to `enqueueScrapeJob()`
- Serialize concurrent 401 token refreshes in `frontend/src/lib/api-client.ts` with a shared in-flight promise so dashboard loads do not hit the `/auth/refresh` throttle
- Add sign-in/sign-out UI and `Authorization: Bearer` headers to the browser extension (`extension/popup.html`, `extension/popup.js`) and cap history fetch to `limit=100`
- Upgrade browser extension with `optional_host_permissions` for deployed HTTPS/HTTP APIs, `refreshToken` rotation on `401`, Free / 100%-off verification before auto-enroll (fail-closed), and `ENROLLED`/`CLICKED` sync to `POST /history`
- Display the signed-in user's real email and role (decoded from JWT) on the Settings page and hide admin-only controls from regular users

### Scraper Engine & Database

- Stop hardcoding `language="English"` across all 10 scraper providers (default to `None` when not explicitly provided) and harden `detect_language()` in `scraper/src/pipeline/normalizer.py` to detect strong non-English signals even on defaulted `"English"` labels while leaving unconfirmed titles as `None` for downstream `langdetect` filtering
- Fix `Database.execute_many` in `scraper/src/db.py` to rewrite `NOW()` to `CURRENT_TIMESTAMP` for SQLite, fix left-to-right `gen_random_uuid()` parameter ordering, serialize `datetime` params to ISO strings on SQLite, and tighten `_is_sqlite` URL detection
- Run the full validation, English language filter, and deduplication pipeline inside `scraper/run_all.py`
- Share a single `Database` connection pool across worker threads in `scraper/run_all.py`, close scraper HTTP sessions, write `FAILED` log entries on provider exceptions, run bounded `validate_active_courses()` (configurable via `VALIDATE_ACTIVE_COURSES` and `VALIDATE_BATCH_SIZE`), support `--provider <name|id>`, and exit non-zero when all providers fail
- Pass `--provider` from `JobsService.triggerPythonScraper()`, honor `SCRAPER_PYTHON_BIN`, log bounded `stderr`, and return honest errors/statuses (`503` / `unavailable`) when Redis is offline
- Replace the simulated `800ms` proxy test delay on Settings page with an instant **Validate Syntax** check
- Add GitHub Actions CI workflow (`.github/workflows/ci.yml`) running backend Jest unit + E2E (with CI-scoped test env vars) + build, scraper pytest, and frontend `tsc` + `eslint` + build on push/PR
- Update `TokenBlacklistService` mocks in backend E2E suites (`auth`, `courses`, `favorites`, `history`, `providers`) with `revokeUserTokens` and `isUserTokenRevoked` (6 suites, 22 passed tests)
- Schedule `validate-active-courses` from Python's scheduler thread in `scraper/src/main.py` and remove dead BullMQ repeatable scheduling from `JobsService.onModuleInit()`
- Track truly new course IDs via `count_new_courses()` in `scraper/src/pipeline/store.py` so notifications are only sent for newly discovered courses
- Aggregate `NEW_COURSES` notifications into one digest per scrape cycle via `notify_new_courses_digest()` in both `scraper/run_all.py` and `scraper/src/main.py`, wire deduplicated `EXPIRING_SOON` alerts for favorited courses (within 6h), and note on Settings that browser push delivery is not enabled

### Refactoring & Chores

- Replace `uuid` package with built-in `node:crypto` `randomUUID()` and remove `uuid`/`@types/uuid` from `backend/package.json`
- Remove unused `NotificationsService` injection/module import from `JobsModule`, unused `notifyNewCourses`/`notifyExpiringSoon` methods from `NotificationsService`, unused `better-sqlite3` import and repeat fake log seeding from `backend/prisma/seed.ts`, and update `scraper/src/providers/__init__.py` docstring count to 10
- Untrack `backend/dev.db` (and add to `.gitignore`), remove stray `pgAdmin ` file, remove unused `scraper/tests/fixtures/course_vania_sample.html`, and remove no-op `frontend/src/proxy.ts`

### Testing & Verification

- Add unit tests for `semanticSearch`, `exportCourses`, `reportExpired`, and refresh-token revocation (`backend`: 17 suites, 127 passed tests), including PG case-insensitive search, filtered semantic search, UTC `timeRange=today`, `expiring_soon` CTE sorting across PostgreSQL and SQLite SQL generation (mixed timestamp `julianday` normalization, `NULL`-last ordering, and matching coupon scoping), GitHub Actions `workflow_dispatch` fallback, fail-closed `503` / Python dependency checks / deferred local start / `FAILED` recovery in `JobsService` and `ProvidersService`, `EmbeddingsService` lazy gating, `validateEnv`, `HealthController`, `SettingsService`/`SettingsController` masking & allowlist, password-change revocation, and offline Redis honesty
- Enable `forbidNonWhitelisted: true` in `backend/test/courses.e2e-spec.ts` and add regression tests for `sortBy=newest`/`sortBy=expiring_soon` and rejecting unknown `sort` param (`backend` E2E: 6 suites, 24 passed tests)
- Add regression tests for SQLite query rewriting, `NOW()` handling, `count_new_courses`, proxy credential redaction, SQLite placeholder-thumbnail `LIKE` matching, `NEW_COURSES` digest aggregation, `EXPIRING_SOON` deduplication, `detect_language()` non-English title detection & `None` fallback, and `run_all.py` pooling/failure logging/validation/`--provider` targeting (`scraper`: 7 files, 115 passed tests)

## [1.0.6] - 2026-11-19

### Automation & CI/CD

- Add GitHub Actions scheduled scraper workflow (`.github/workflows/scrape.yml`) running every 12 hours (`0 */12 * * *`) with manual `workflow_dispatch` trigger
- Upgrade GitHub Actions to `actions/checkout@v7` and `actions/setup-python@v7` with Node 24 runtime support and pip dependency caching
- Add database connection validation check in CI workflow to ensure `DATABASE_URL` secret availability before execution

### Scraper Engine & Database

- Support full PostgreSQL connection string / DSN formatting in `scraper/src/db.py` to seamlessly connect with cloud databases (Supabase, Neon)
- Harden database connection pool error handling and logging during connection attempts

### Security & Networking

- Support dynamic wildcard matching for `*.vercel.app` frontend preview and production domains in NestJS CORS policy (`main.ts`)
- Retain configurable `CORS_ORIGIN` allowlist enforcement for custom production domains

### Testing & Verification

- Overhaul end-to-end test suite (`test/*.e2e-spec.ts`) with module configuration adjustments for authentication, Redis caching, and database seeding
- Verify all 13 backend unit test suites (83 tests) and 6 E2E test suites (22 tests) passing without errors

### Documentation & Deployment

- Add comprehensive [`Free Deployment Strategy`](Free%20Deployment%20Strategy) guide outlining a 100% free serverless architecture using Vercel, Koyeb/Render, Supabase/Neon, and GitHub Actions
- Update [`README.md`](README.md) and [`Udemy Course Finder.md`](Udemy%20Course%20Finder.md) with browser extension installation steps, parallel scraping documentation, updated API endpoints, and resolved technical debt

## [1.0.5] - 2026-11-19

### Features

- Add parallel scraper execution in `scraper/run_all.py` with multi-threaded concurrent scraping (`max_workers=5`) for 5x–10x faster execution
- Add browser extension assistant (`extension/` Manifest V3) with 1-click batch auto-enrollment and multi-tab opening using active Udemy sessions
- Add community "Report Expired" flagging on course cards and backend API endpoint (`POST /courses/:id/report-expired`) to instantly deactivate exhausted coupons
- Add "Today Only" discovery time-range filter (`timeRange=today|24h|all`) in backend repository, API DTO, and frontend catalog toolbar

### Security & Stability

- Harden CORS configuration in NestJS `main.ts` to enforce `CORS_ORIGIN` domain allowlisting in production environments
- Add SQLite busy timeout (`timeout=30.0`) in `scraper/src/db.py` to ensure thread-safe connection pooling without database locking

## [1.0.4] - 2026-11-19

### Features

- Add opened course tracking with visual `OPENED` tag badge, card de-emphasis, and `Open Again` action button
- Add one-click **Hide Opened** toolbar filter toggle to hide previously clicked/enrolled courses
- Add optimistic local history tracking in course catalog for instantaneous UI state updates
- Add dedicated empty state with direct "Show All Courses" action when all courses on a page are opened
- Add standalone live scraper runner (`scraper/run_all.py`) to run all 10 sources sequentially and sync directly to SQLite/PostgreSQL without Redis

### Refactoring & Performance

- Fix and harden scraper path resolution in NestJS `JobsService` using multi-candidate dynamic path search (`process.cwd()`, `__dirname`)
- Format codebase and improve TypeScript strict type safety across backend and frontend services
- Update course catalog search parameters and sorting options

### Documentation

- Add comprehensive cloud deployment strategies (`Deployment Strategy`, `Free Deployment Strategy`) for free-tier hosting (Render, Supabase, Vercel)
- Update README and Product Requirements Document (`Udemy Course Finder.md`) with standalone scraper execution and opened course tracking

## [1.0.3] - 2026-07-27

### Bug Fixes

- Fix error logging during embedding pipeline initialization
- Fix `start:prod` script path to point to `dist/src/main`
- Fix port-clearing commands in README to prevent script termination on empty process hits
- Fix merge conflict in README.md

### Refactoring

- Unify active coupon filtering, optimize recommendation logic, and clean up search parameters
- Simplify application bootstrap process in `main.ts`

### Chores

- Update build configuration to disable out-dir deletion and enable source maps in dev mode
- Exclude build artifacts, test files, and prisma databases from tsconfig compilation
- Update entry point configuration in `main.ts`
- Add environment template and update prisma seed script to use ts-node

### Documentation

- Overhaul installation guide with detailed prerequisites, setup modes, and troubleshooting steps
- Add troubleshooting guide for port conflicts, API access, and embedding initialization issues
- Add `npx kill-port` commands to troubleshooting guide for port management
- Update build prerequisites and installation instructions for onnxruntime-node embedding integration
- Add frontend `.env.example` and update installation & troubleshooting guide
- Update installation instructions with npm lifecycle script approval and Prisma generation steps
- Update README with build verification steps and production server instructions
- Add documentation for handling interactive Prisma database push prompts

## [1.0.2] - 2026-07-27

### Features

- Add pagination, language filtering, and app icon support
- Implement user notification preferences, password visibility toggles, and admin user management interface
- Add MIT license, upgrade to Next.js 16, and document project architecture and features

### Documentation

- Create production requirements document for Udemy Course Finder
