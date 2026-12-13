# Alko MCP Server

A production-grade [Model Context Protocol (MCP)](https://modelcontextprotocol.io/) server that provides AI assistants with access to the [Alko.fi](https://www.alko.fi/) alcohol product catalog, real-time store & webshop availability, store hours, nearby store geo-search, official cocktail & food recipes, and Vivino wine ratings.

## Features

- **Product Search & Store Inventory**: Search ~11,700 products by name, type, country, region, price, alcohol %, organic/vegan, whiskey smokiness — or pass `storeId` to search live in-stock inventory at a specific store
- **Product Details**: Get detailed info including enriched data from Alko's product API (taste profile, usage tips, food pairings, certificates, ingredients, whiskey smokiness)
- **Store & Webshop Availability**: Check real-time stock across physical Alko stores (filterable by city) and Alko's online webshop
- **Store Hours & Holiday Schedules**: Check opening hours in Finnish time (`Europe/Helsinki`) for today, tomorrow, a specific date (`YYYY-MM-DD`), or full 7-day weekly & holiday exception schedules, with `openNow=true` filtering
- **Nearby Store Geo-Search & Pickup Points**: Find the closest Alko stores (and ~97 pickup points / `noutopisteet`) by latitude/longitude sorted by distance
- **Recommendations**: Official Alko food pairing recommendations across 32 food categories plus occasion, budget, and dietary filters
- **Cocktail, Mocktail & Food Recipes**: Search Alko's official drink recipes (173 cocktails/mocktails) and food recipes (865 dishes) in `fi`, `sv`, or `en`
- **Vivino Ratings**: Look up wine ratings from Vivino.com by name/winery or direct HTTPS URL (with two-tier memory + Firestore caching)
- **MCP Resources & Prompts**: Built-in catalog reference resources (`alko://catalog/*`), dynamic product/store resource templates, and guided sommelier/cocktail/party-planning prompts

All tools return **compact JSON** (null values stripped) for efficient LLM token usage.

## Demo

<video src="https://github.com/user-attachments/assets/ca9535c2-b3e4-44da-b509-5f55793b9d4a" controls width="100%"></video>

*Claude Desktop using Alko MCP to search products, check availability, and get recommendations.*

## MCP Tools (12)

| Tool | Description |
|------|-------------|
| `search_products` | Search catalog by name, `storeId` (live store stock), type, country, region, price, alcohol %, organic, vegan, smokiness |
| `get_product` | Get product details by ID; `includeEnrichedData=true` fetches taste profile, usage tips, food pairings, certificates, ingredients, smokiness |
| `get_availability` | Check real-time physical store stock (filterable by city) + online webshop availability |
| `list_stores` | List ~360 Alko stores by city (optionally include ~97 pickup points via `includePickupPoints=true`) |
| `get_store_hours` | Get store hours for today/tomorrow, a specific `date` (`YYYY-MM-DD`), or full weekly & holiday exception schedules (`includeWeekly=true`) |
| `find_nearby_stores` | Find nearest Alko stores (and optional pickup points) by `latitude`/`longitude` and `radiusKm` |
| `get_recommendations` | Get product recommendations using Alko's official food pairing API (32 categories) or occasion/preferences |
| `get_vivino_rating` | Get Vivino wine rating by wine name/winery or validated `https://www.vivino.com/...` URL |
| `search_recipes` | Search official Alko cocktail, mocktail, and food recipes (`type`, `drinkType`, `locale`) |
| `sync_products` | Admin: Sync ~11,700 products from Alko's JSON search API into Firestore (preserves enriched fields) |
| `sync_stores` | Admin: Sync ~360 stores, coordinates, weekly hours, and holiday exceptions from Alko `/api/stores` |
| `get_sync_status` | Check database health, product count, and last sync timestamp |

## MCP Resources & Prompts

**Resources:**
- `alko://catalog/types` — Valid Finnish product `type` values with English translations
- `alko://catalog/food-symbols` — All 32 live Alko food pairing categories and `symbolId` values
- `alko://catalog/beer-types` — Valid `beerType` filter values
- `alko://products/{productId}` — Dynamic product record with enriched data
- `alko://stores/{storeId}` — Dynamic store details with weekly & holiday hours

**Prompts:**
- `sommelier-pairing` — Pair drinks with a dish/menu, check local stock, and verify Vivino ratings
- `cocktail-shopping-list` — Look up an official Alko cocktail/mocktail recipe and build an itemized Alko shopping list
- `party-planner` — Calculate bottle counts (including non-alcoholic options), budget, and store pickup plan

## Quick Start

### Prerequisites

- Node.js 24+
- Google Cloud Firestore (or Firestore emulator for local dev)
- Playwright Chromium (only required for `get_vivino_rating`; all Alko integrations use native `fetch()` JSON APIs)

### Installation

```bash
# Clone the repository
git clone https://github.com/markusl/alko-mcp.git
cd alko-mcp

# Install dependencies
npm install

# Install Playwright Chromium (for Vivino ratings)
npx playwright install chromium

# Build
npm run build
```

### Local Development with Firestore Emulator

**Step 1: Start Firestore Emulator** (keep running in background)
```bash
gcloud emulators firestore start --host-port=localhost:8081
```

**Step 2: Start Claude Desktop** (or other AI assistant)

The MCP server automatically loads bundled seed data (~11,900 products, ~360 stores) on the first query if the emulator is empty.

> **Note**: The emulator doesn't persist data across restarts; seed data auto-loads again on first use.

#### Optional: Fresh Data Sync

```bash
export FIRESTORE_EMULATOR_HOST=localhost:8081

# Sync fresh products from Alko's JSON search API
npm run sync-data

# Sync fresh stores, coordinates & weekly hours from Alko /api/stores
npm run sync-stores

# Export to seed file (shows diff)
npm run export-seed
```

## AI Assistant Configuration

### Claude Desktop

Config file: `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS)

**Local development:**
```json
{
  "mcpServers": {
    "alko": {
      "command": "node",
      "args": ["/absolute/path/to/alko-mcp/dist/server.js"],
      "env": {
        "FIRESTORE_EMULATOR_HOST": "localhost:8081"
      }
    }
  }
}
```

**Production (Cloud Run):**
```json
{
  "mcpServers": {
    "alko": {
      "url": "https://YOUR-CLOUD-RUN-URL.run.app/mcp",
      "transport": "streamable-http"
    }
  }
}
```

### ChatGPT Desktop

Config file: `~/.config/chatgpt/mcp.json` (macOS/Linux) or `%APPDATA%\chatgpt\mcp.json` (Windows)

```json
{
  "servers": {
    "alko": {
      "url": "https://YOUR-CLOUD-RUN-URL.run.app/mcp",
      "transport": "streamable-http"
    }
  }
}
```

### Google Gemini (AI Studio)

```bash
MCP_TRANSPORT=http PORT=3000 node dist/server.js
```

Connect AI Studio to `http://localhost:3000/mcp` (or your Cloud Run `/mcp` URL).

### Claude Code CLI

Add to your project's `.mcp.json`:

```json
{
  "mcpServers": {
    "alko": {
      "command": "node",
      "args": ["./dist/server.js"],
      "env": {
        "FIRESTORE_EMULATOR_HOST": "localhost:8081"
      }
    }
  }
}
```

## Example Prompts

- **Basic Search:** *"Etsi minulle hyviä italialaisia punaviinejä alle 20 euroa"*
- **Store-Scoped Inventory:** *"Mitä Barolo-viinejä on tällä hetkellä hyllyssä Helsingin Arkadian Alkossa?"*
- **Food Pairing:** *"Suosittele viiniä grillatulle lohelle, budjetti 15–25 euroa."*
- **Nearby Stores & Holiday Hours:** *"Mikä Alko on lähimpänä Helsingin rautatieasemaa ja onko se auki tänä sunnuntaina?"*
- **Cocktails & Recipes:** *"Etsi Negroni-resepti Alkosta ja kerro mitkä pullot tarvitsen."*
- **Vivino Ratings:** *"Etsi punaviinejä 15–25€ ja tarkista niiden Vivino-arvostelut."*

## Data Sources

All Alko integrations use Alko.fi's public JSON APIs directly via Node `fetch()` (no browser required):

- **Product Catalog, Store Inventory & Food Pairings:** `POST https://www.alko.fi/api/search/product?lang=fi` (~11,700 products)
- **Enriched Product Details:** `GET https://www.alko.fi/api/product-api/products/{productId}` (taste profile, usage tips, food pairings, certificates, ingredients, whiskey `Savuisuus` scale)
- **Physical Store Availability:** `GET https://www.alko.fi/api/product-api/availability/{productId}`
- **Webshop Availability:** `GET https://www.alko.fi/api/intershop/availability/webshop/{id1}:{id2}:...`
- **Stores, Coordinates & Weekly/Holiday Hours:** `GET https://www.alko.fi/api/stores?limit=500&skip=0` (~359 stores + ~97 pickup points)
- **Cocktail, Mocktail & Food Recipes:** `POST https://www.alko.fi/api/content-search` (173 drink recipes, 865 food recipes)
- **Vivino Ratings:** Playwright-based lookup on `https://www.vivino.com` (cached in memory + Firestore)

## Development

```bash
npm run build        # Compile TypeScript
npm run dev          # Run with tsx watch mode
npm run typecheck    # Type check without emitting
npm run lint         # Run ESLint
npm run test         # Run tests in watch mode
npm run test:run     # Run offline unit & integration tests (272 tests)
npm run test:e2e     # Run live E2E tests against Alko.fi, Vivino, and MCP transports (14 tests)
npm run sync-data    # Sync products from Alko JSON search API
npm run sync-stores  # Sync stores from Alko /api/stores
npm run export-seed  # Export Firestore data to data/seed-data.json
```

### Logs

Logs are written to `stderr` (stdout is reserved for MCP JSON-RPC) and `<os.tmpdir()>/alko-mcp.log`.

## Deployment to Google Cloud Run

```bash
gcloud run deploy alko-mcp \
  --source . \
  --region europe-north1 \
  --memory 2Gi \
  --cpu 2 \
  --execution-environment gen2 \
  --set-env-vars="MCP_TRANSPORT=http" \
  --allow-unauthenticated
```

See [DEPLOYMENT.md](DEPLOYMENT.md) for API token authentication, Cloud Build CI/CD, and Cloud Scheduler options.

## Legal Disclaimer

- Alko product, store, and recipe data is publicly accessible data from Alko.fi
- API calls and Vivino lookups respect rate limits and backoff
- This is an unofficial project not affiliated with Alko Oy
- Alcohol products can only be purchased by persons 18+ in Finland

## License

MIT License
