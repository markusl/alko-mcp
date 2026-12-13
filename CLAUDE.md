# Alko MCP Server

MCP (Model Context Protocol) server for querying the Alko.fi alcohol product catalog, real-time store & webshop availability, store hours, nearby stores, official cocktail & food recipes, and Vivino wine ratings.

**Note:** All tools return compact JSON (null values stripped) for efficient LLM processing. Uncaught tool errors return MCP `isError: true` responses.

## Requirements

- Node.js 24+
- Google Cloud Firestore (or emulator for local dev)
- Playwright Chromium (used only by `VivinoScraper` for `get_vivino_rating`; all Alko.fi integrations use native `fetch()` against Alko's JSON APIs)

## Project Structure

```
alko-mcp/
├── src/
│   ├── server.ts                  # MCP server entry point (STDIO & stateless HTTP)
│   ├── config.ts                  # Configuration and environment variables
│   ├── tools/                     # MCP tool implementations (12 tools)
│   │   ├── search-products.ts     # Catalog + live store-scoped (storeId) search
│   │   ├── get-product.ts         # Product lookup + API enriched data caching
│   │   ├── get-availability.ts    # Physical store stock + online webshop stock
│   │   ├── list-stores.ts         # Store listing + optional pickup points
│   │   ├── get-store-hours.ts     # Today/tomorrow, date lookup, weekly & holiday hours
│   │   ├── find-nearby-stores.ts  # Haversine geo-distance nearest-store search
│   │   ├── get-recommendations.ts # Official Alko food pairing + occasion recommendations
│   │   ├── get-vivino-rating.ts   # Vivino wine ratings (URL-validated)
│   │   └── search-recipes.ts      # Official Alko cocktail, mocktail & food recipes
│   ├── resources/
│   │   └── index.ts               # MCP static resources & product/store templates
│   ├── prompts/
│   │   └── index.ts               # Guided MCP prompts (sommelier, cocktail, party)
│   ├── services/
│   │   ├── firestore.ts           # Firestore database operations (bulk getAll, batch writes)
│   │   ├── scraper.ts             # Alko.fi JSON REST API client (fetch-based)
│   │   ├── vivino-scraper.ts      # Playwright-based Vivino scraper (isolated pages)
│   │   ├── cache.ts               # LRU memory cache (products, full search results)
│   │   └── data-sync.ts           # Product & store sync + automatic seed bootstrapping
│   ├── types/
│   │   ├── product.ts
│   │   ├── store.ts
│   │   ├── availability.ts
│   │   ├── food-symbols.ts        # 32 live Alko foodSymbolId mappings
│   │   ├── recipe.ts
│   │   ├── vivino.ts
│   │   └── seed-data.ts
│   └── utils/
│       ├── logger.ts              # Pino logger (writes to stderr + os.tmpdir()/alko-mcp.log)
│       ├── rate-limiter.ts        # Rate limiting & exponential backoff
│       └── excel-parser.ts        # Optional Excel parser (when ALKO_PRICE_LIST_URL is .xlsx)
├── scripts/
│   ├── sync-data.ts               # Sync products from Alko JSON search API
│   ├── sync-stores.ts             # Sync stores from Alko /api/stores
│   ├── export-seed-data.ts        # Export Firestore data to seed-data.json with diff
│   └── test-tools.ts              # Manual tool smoke script
├── data/
│   └── seed-data.json             # Bundled seed data (auto-loaded if Firestore empty)
├── tests/
│   ├── unit/                      # Unit tests (parsers, search, food symbols, Vivino, etc.)
│   ├── integration/               # Integration tests (tools, store hours)
│   ├── e2e/                       # Live E2E tests (Alko APIs, Vivino, MCP STDIO/HTTP)
│   └── fixtures/                  # Test data (6,000+ products)
└── dist/                          # Compiled JavaScript output
```

## Available MCP Tools (12)

1. **`search_products`** — Search catalog by `query`, `storeId` (live in-stock inventory at a specific store via Alko search API), `type`, `country`, `region`, `minPrice`/`maxPrice`, `minAlcohol`/`maxAlcohol`, `assortment`, `specialGroup`, `beerType`, `isNew`, `isOrganic`, `isVegan`, `minSmokiness`/`maxSmokiness`, `sortBy` (`name`, `price`, `alcohol` → `alcoholPercentage`, `pricePerLiter`), `sortOrder`, `limit`, `offset`.
2. **`get_product`** — Retrieve product by `productId`. `includeEnrichedData=true` fetches `tasteProfile`, `usageTips`, `foodPairings`, `certificates`, `ingredients`, `smokiness`, `smokinessLabel` from `GET /api/product-api/products/{id}` and caches them to Firestore.
3. **`get_availability`** — Check real-time physical store stock (`GET /api/product-api/availability/{id}`) and online webshop stock (`GET /api/intershop/availability/webshop/{id}`). Filters stores by `city` (using API `city` field with `storeName` fallback).
4. **`list_stores`** — List ~360 Alko stores filtered by `city` (case-insensitive). Set `includePickupPoints=true` to also include ~97 pickup points (`noutopisteet`) live from `/api/stores`.
5. **`get_store_hours`** — Opening hours in Finnish time (`Europe/Helsinki`) for today/tomorrow, a specific `date` (`YYYY-MM-DD`, prioritizing `holidayExceptions` over `weeklyHours`), or full 7–8 day weekly & holiday schedules (`includeWeekly=true`). Supports `storeId`, `storeName`, `city`, `openNow`, and auto-refreshes stale store data. Handles both `-`/`–` dashes and `SULJETTU`/`Kiinni`.
6. **`find_nearby_stores`** — Haversine geo-distance search given `latitude`, `longitude`, `radiusKm` (default 25 km), `openNow`, `includePickupPoints`, `limit`.
7. **`get_recommendations`** — Recommends products via Alko's official food pairing API (`foodPairing`, 32 Finnish/English categories) or occasion/preferences (`preferredTypes`, `priceRange`, `preferOrganic`, `preferVegan`, `country`).
8. **`get_vivino_rating`** — Looks up Vivino ratings by `wineName`/`winery` or direct `vivinoUrl` (validated to HTTPS `vivino.com` wine URLs to prevent SSRF). Two-tier cache (L1 1h memory + L2 Firestore with SHA-256 cache keys).
9. **`search_recipes`** — Searches Alko's official cocktail/mocktail recipes (`type: "drink"`), food recipes (`type: "food"`), and articles (`type: "article"`/`"all"`) via `POST /api/content-search`. Supports `query`, `drinkType` (`Cocktail`, `Mocktail`, `Glögi`, `Spritz`, etc.), `locale` (`fi`, `sv`, `en`), and `limit`.
10. **`sync_products`** — Admin: Paginates `POST /api/search/product?lang=fi` (`top: 1000`) to sync ~11,700 products via bulk `db.getAll()` + batched writes while preserving existing enriched fields.
11. **`sync_stores`** — Admin: Fetches all physical Alko stores from `GET /api/stores?limit=500&skip=0` with coordinates, weekly hours, holiday exceptions, and accessibility, and batch-writes them to Firestore.
12. **`get_sync_status`** — Returns `productCount`, `lastSync`, and `lastSyncStatus`.

### Available Food Pairings (32 Live Categories)

Aperitiivi, Blinit, Grilliruoka, Itämainen ruoka, Kana, kalkkuna, Keitot, Lammas, Makea jälkiruoka, Maksa, Marjat ja hedelmät, Mausteiset ja lihaisat makkarat, Miedot juustot, Miedot makkarat, Nauta, Noutopöytä, Pasta ja pizza, Pataruoka, Pikkusuolaiset, Porsas, Rasvainen kala, Riista, Riistalinnut, Salaatit, kasvisruoka, Seurustelujuoma, Sienet, Simpukat ja osterit, Suklaaherkut, Sushi, Tulinen ruoka, Vähärasvainen kala, Voimakkaat juustot, Äyriäiset.

## MCP Resources & Prompts

- **Static Resources:** `alko://catalog/types`, `alko://catalog/food-symbols`, `alko://catalog/beer-types`
- **Resource Templates:** `alko://products/{productId}`, `alko://stores/{storeId}`
- **Prompts:** `sommelier-pairing`, `cocktail-shopping-list`, `party-planner`

## Data Sources (Alko.fi JSON APIs)

All Alko.fi calls use native `fetch()` with a standard Chrome `User-Agent` (required by Alko's WAF) and `Accept: application/json`:

- **Product Search / Catalog / Store Stock / Food Symbols:** `POST https://www.alko.fi/api/search/product?lang=fi`
- **Product Details (Enriched):** `GET https://www.alko.fi/api/product-api/products/{productId}`
- **Physical Store Availability:** `GET https://www.alko.fi/api/product-api/availability/{productId}`
- **Webshop Availability:** `GET https://www.alko.fi/api/intershop/availability/webshop/{id1}:{id2}:...`
- **Stores & Pickup Points:** `GET https://www.alko.fi/api/stores?limit=500&skip=0`
- **Recipes & Articles:** `POST https://www.alko.fi/api/content-search`

*Note: Alko retired its legacy Intershop storefront and `.xlsx` price list URL. If `ALKO_PRICE_LIST_URL` is explicitly pointed to a `.xlsx` URL, `DataSyncService` still supports Excel parsing.*

## Database (Firestore)

Collections:
- `products` — Product catalog keyed by product ID
- `stores` — Store info, coordinates, today/tomorrow & weekly/holiday hours keyed by store ID
- `availability` — Product availability per store (`{productId}_{storeId}`)
- `vivinoRatings` — Cached Vivino ratings keyed by SHA-256 hash
- `syncLogs` — Sync operation history

## Configuration

Environment variables:
- `GOOGLE_CLOUD_PROJECT` — GCP project ID (defaults to `alko-mcp-dev` when `FIRESTORE_EMULATOR_HOST` is set)
- `FIRESTORE_EMULATOR_HOST` — Local emulator host (e.g., `localhost:8081`)
- `FIRESTORE_DATABASE_ID` — Firestore database ID (default: `(default)`)
- `ALKO_PRICE_LIST_URL` — Product sync source (default: `https://www.alko.fi/api/search/product?lang=fi`; `.xlsx` triggers Excel parser)
- `SCRAPE_RATE_LIMIT_MS` — Minimum delay between outbound API requests (default: `2000`, min `1000`)
- `SCRAPE_CACHE_TTL_MS` — Availability memory cache TTL (default: `3600000`)
- `LOG_LEVEL` — Pino log level (default: `info`)
- `MCP_TRANSPORT` — `stdio` (default) or `http`
- `PORT` — HTTP server port (default: `8080`; setting `PORT` also enables HTTP mode)
- `API_TOKEN` — Optional Bearer token for HTTP auth (constant-time `timingSafeEqual`; `/health` is unauthenticated)
- `K_SERVICE` — Auto-detected Cloud Run environment flag

## Development & Testing Commands

```bash
npm run build        # Compile TypeScript to dist/
npm run dev          # Run with tsx watch mode
npm run typecheck    # Type check without emitting
npm run lint         # Run ESLint on src/
npm run test         # Vitest watch mode
npm run test:run     # Offline unit & integration tests (10 files, 272 tests)
npm run test:e2e     # Live E2E tests against Alko.fi, Vivino, and MCP transports (2 files, 14 tests)
npm run sync-data    # Sync products from Alko JSON API
npm run sync-stores  # Sync stores from Alko /api/stores
npm run export-seed  # Export Firestore data to data/seed-data.json
```

## Key Implementation Notes

1. **Stateless HTTP isolation:** `startHttpServer()` creates a fresh `McpServer` + `StreamableHTTPServerTransport` per HTTP request and closes both on `res.close`, avoiding transport concurrency races.
2. **Logger writes to stderr + file:** stdout is strictly reserved for MCP JSON-RPC frames.
3. **Finnish timezone (`Europe/Helsinki`):** All store open/closed checks, stale-data comparisons, and weekly date lookups use `Europe/Helsinki` so Cloud Run (UTC) behaves identically to Finland.
4. **Vivino SSRF & Firestore key safety:** `validateVivinoUrl()` enforces `https:` and `vivino.com` wine paths; `toVivinoCacheKey()` hashes keys with SHA-256 so `/` never breaks Firestore document paths; `VivinoScraper` uses an isolated Playwright `Page` per request.
5. **Enriched data preservation:** `FirestoreService.upsertProducts()` bulk-reads existing docs via `db.getAll()` and preserves previously cached enriched fields when syncing catalog updates.
6. **Cache immutability:** Cached search results store full `ProductSearchResult` (`products`, `total`, `hasMore`) and return shallow copies to avoid mutation.
