# Alko MCP Server - Architecture Documentation

This document describes the architecture, design principles, and key components of the Alko MCP (Model Context Protocol) server.

## Overview

Alko MCP enables AI assistants (Claude, ChatGPT, Gemini, etc.) to query the Finnish state alcohol retailer Alko's product catalog, check real-time store and webshop availability, look up weekly/holiday store hours and nearby locations, search official cocktail & food recipes, and check Vivino wine ratings.

```
┌─────────────────────────────────────────────────────────────────────────┐
│                    MCP Client (Claude / ChatGPT / CLI)                   │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ MCP Protocol (STDIO or Streamable HTTP)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│                          Alko MCP Server                                 │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │                   Tools (12) │ Resources (5) │ Prompts (3)       │   │
│  └─────────────────────────────────────────────────────────────────┘   │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │                        Services Layer                            │   │
│  │  FirestoreService │ AlkoScraper (REST) │ VivinoScraper │ Cache   │   │
│  │  DataSyncService                                                 │   │
│  └─────────────────────────────────────────────────────────────────┘   │
│  ┌─────────────────────────────────────────────────────────────────┐   │
│  │                        Utilities Layer                           │   │
│  │         RateLimiter │ ExcelParser │ Logger │ Config              │   │
│  └─────────────────────────────────────────────────────────────────┘   │
└───────────────┬───────────────────────┬───────────────────────┬─────────┘
                ▼                       ▼                       ▼
        ┌───────────────┐     ┌─────────────────┐     ┌─────────────────┐
        │   Firestore   │     │ Alko.fi JSON    │     │   Vivino.com    │
        │   Database    │     │ REST APIs       │     │  (Playwright)   │
        └───────────────┘     └─────────────────┘     └─────────────────┘
```

## Design Principles

### 1. Direct JSON API Integration for Alko.fi
Alko.fi runs on Next.js + Azure AI Search with public JSON REST endpoints. `AlkoScraper` (`src/services/scraper.ts`) calls these endpoints directly via Node `fetch()` with a Chrome `User-Agent`, `RateLimiter`, `ExponentialBackoff`, and `AbortSignal.timeout(30000)` — eliminating Playwright overhead and DOM fragility for all Alko operations.

Playwright is used **only** by `VivinoScraper` (`src/services/vivino-scraper.ts`), with isolated per-request `Page` instances and strict HTTPS `vivino.com` URL validation (`validateVivinoUrl`) to prevent SSRF.

### 2. Stateless HTTP Isolation & Constant-Time Auth
In HTTP mode (`StreamableHTTPServerTransport`), each incoming request to `/mcp` creates an isolated `McpServer` and transport instance that closes when the HTTP response ends, preventing shared-transport race conditions under concurrent calls. When `API_TOKEN` is set, Bearer tokens are compared with `crypto.timingSafeEqual` (`/health` remains unauthenticated).

### 3. Multi-Layer Caching
- **Products:** L1 LRU memory cache (5,000 items, 1h TTL) → L2 Firestore (persistent, enriched fields preserved across syncs)
- **Search Results:** L1 LRU memory cache (500 queries, 15m TTL) storing full `ProductSearchResult` (`products`, `total`, `hasMore`)
- **Availability:** L1 LRU memory cache (1,000 products, configurable TTL, default 1h) → L2 Firestore `availability` collection
- **Live Stores (for geo-search / weekly schedules / pickup points):** 15m LRU cache in `AlkoScraper`
- **Vivino Ratings:** L1 LRU memory cache (500 items, 1h TTL) → L2 Firestore `vivinoRatings` collection keyed by SHA-256 hash (`toVivinoCacheKey`)

### 4. Automatic Seed Data Loading
On the first catalog query, `ensureData()` checks if Firestore is empty and automatically batch-loads `data/seed-data.json`. Transient errors are not sticky, allowing recovery on subsequent requests.

### 5. Compact JSON & Standardized MCP Errors
Tool responses strip `null` values and serialize Firestore `Timestamp`s to ISO-8601 strings. Tool handlers are wrapped with `wrapToolHandler()` so runtime failures return MCP `{ isError: true, content: [...] }` responses.

## Component Architecture

### MCP Interface (`src/server.ts`, `src/tools/`, `src/resources/`, `src/prompts/`)

**Tools (12):**
| Tool | Source | Purpose |
|------|--------|---------|
| `search_products` | Firestore or live `/api/search/product` (`storeId`) | Full-text & filtered product search or live per-store inventory |
| `get_product` | Firestore + `/api/product-api/products/{id}` | Product details with optional API-enriched metadata |
| `get_availability` | `/api/product-api/availability/{id}` + `/api/intershop/availability/webshop/{id}` | Real-time physical store stock + online webshop stock |
| `list_stores` | Firestore or `/api/stores` (`includePickupPoints`) | List stores (and optional pickup points) by city |
| `get_store_hours` | Firestore + `/api/stores` | Today/tomorrow, specific `date`, weekly & holiday schedules in `Europe/Helsinki` |
| `find_nearby_stores` | `/api/stores` (cached) | Haversine distance-sorted nearest stores & pickup points |
| `get_recommendations` | `/api/search/product` (`foodSymbolId`) + Firestore | Official food pairing (32 categories) & occasion recommendations |
| `get_vivino_rating` | Playwright (`vivino.com`) + Firestore cache | Wine ratings by name/winery or validated URL |
| `search_recipes` | `/api/content-search` | Official cocktail, mocktail, and food recipes (`fi`/`sv`/`en`) |
| `sync_products` | `/api/search/product` (paginated `top: 1000`) | Admin: sync ~11,700 products preserving enriched fields |
| `sync_stores` | `/api/stores` | Admin: sync ~359 stores with coordinates & weekly hours |
| `get_sync_status` | Firestore `syncLogs` + `products` count | Database freshness check |

**Resources (5):**
- Static: `alko://catalog/types`, `alko://catalog/food-symbols`, `alko://catalog/beer-types`
- Templates: `alko://products/{productId}`, `alko://stores/{storeId}`

**Prompts (3):**
- `sommelier-pairing`, `cocktail-shopping-list`, `party-planner`

### Alko.fi REST API Endpoints (`src/services/scraper.ts`)
- `POST /api/search/product?lang=fi` — Full catalog pagination (`top: 1000`), food symbol filtering (`filters: [{ field: "foodSymbolId", value: [...], method: "eq" }]`), and store inventory filtering (`field: "storeId"`)
- `GET /api/product-api/products/{productId}` — Enriched product metadata (`adjectives`, `marketingUsage`, `classifications`, `certificates`, `communicationCertificates`, `characteristics`, `ingredientsList`, `scales`)
- `GET /api/product-api/availability/{productId}` — Per-store stock counts, `city`, coordinates, and `openHours`
- `GET /api/intershop/availability/webshop/{id1}:{id2}:...` — Batch online webshop availability
- `GET /api/stores?limit=500&skip=0` — All outlets (`outletType: "1"` stores + `outletType: "2"` pickup points), coordinates, 8-day `openHours`, `openHoursException`, and `unobstructured`
- `POST /api/content-search` — Cocktail/mocktail recipes (`drinkRecipe`), food recipes (`foodRecipe`), and articles (`article`)

### Firestore Service (`src/services/firestore.ts`)
- Maps `sortBy: 'alcohol'` to Firestore field `alcoholPercentage`.
- Automatically switches to client-side filtering & sorting when full-text `query`, `region`, `isOrganic`/`isVegan`, `smokiness`, `offset > 0`, or multi-field/mismatched range queries are used — avoiding Firestore composite-index `FAILED_PRECONDITION` errors.
- Uses bulk `db.getAll(...refs)` (500 docs/batch) in `upsertProducts()` and batched writes in `upsertStores()`.

## Firestore Collections

```
firestore/
├── products/{productId}             # ~11,700 documents (base + cached enriched fields)
├── stores/{storeId}                 # ~360 documents (location, coordinates, weekly & holiday hours)
├── availability/{productId}_{storeId} # Dynamic store stock cache
├── vivinoRatings/{sha256Key}        # Persistent Vivino rating cache
└── syncLogs/{logId}                 # Product & store sync history
```

## Testing Strategy

```
tests/
├── unit/                          # Fast isolated tests (parsers, search relevance, food symbols, rate limiter, Vivino security)
├── integration/                   # Tool handler tests with mocked Firestore & services (tools, store hours)
├── e2e/                           # Live E2E tests against real Alko.fi APIs, Vivino.com, and MCP STDIO/HTTP transports
└── fixtures/                      # Real + 6,000 generated product fixtures
```

- `npm run test:run`: 10 files, 272 offline unit & integration tests
- `npm run test:e2e`: 2 files, 14 live E2E tests
