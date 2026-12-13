import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { createServer } from 'http';
import { timingSafeEqual } from 'crypto';
import { config, validateConfig } from './config.js';
import { logger } from './utils/logger.js';

// Tool imports
import {
  searchProducts,
  searchProductsSchema,
  getProduct,
  getProductSchema,
  getAvailability,
  getAvailabilitySchema,
  listStores,
  listStoresSchema,
  getStoreHours,
  getStoreHoursSchema,
  findNearbyStores,
  findNearbyStoresSchema,
  getRecommendations,
  getRecommendationsSchema,
  getVivinoRating,
  getVivinoRatingSchema,
  searchRecipes,
  searchRecipesSchema,
} from './tools/index.js';

// Resources & Prompts imports
import { registerResources } from './resources/index.js';
import { registerPrompts } from './prompts/index.js';

// Service imports
import { getDataSyncService } from './services/data-sync.js';
import { getAlkoScraper } from './services/scraper.js';
import { getVivinoScraper } from './services/vivino-scraper.js';

/**
 * Convert data to compact JSON for LLM consumption
 * Removes null values and Firestore timestamps to minimize token usage
 */
function toCompactJson(data: unknown): string {
  return JSON.stringify(data, (_key, value) => {
    if (value === null) return undefined;
    if (value && typeof value === 'object' && '_seconds' in value) {
      return new Date(value._seconds * 1000).toISOString();
    }
    if (value && typeof value.toDate === 'function') {
      return value.toDate().toISOString();
    }
    return value;
  });
}

/**
 * Wrap a tool handler so exceptions become clean MCP isError responses
 */
function wrapToolHandler<T>(fn: (params: T) => Promise<unknown>) {
  return async (params: unknown) => {
    try {
      const result = await fn(params as T);
      return {
        content: [{ type: 'text' as const, text: toCompactJson(result) }],
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.error('Tool execution failed', { error: message });
      return {
        isError: true,
        content: [{ type: 'text' as const, text: JSON.stringify({ error: message }) }],
      };
    }
  };
}

/**
 * Create and configure the MCP server
 */
function createMcpServer(): McpServer {
  const server = new McpServer({
    name: 'alko-mcp',
    version: '1.1.0',
  });

  // ============== Register Tools ==============

  // Search Products (catalog or live store inventory via storeId)
  server.registerTool(
    'search_products',
    {
      title: 'Search Alko Products',
      description:
        'Search Finnish Alko alcohol catalog (~11,700 products). Filter by name, storeId (live in-stock inventory at a specific store), type, country, region, price, alcohol%, organic, vegan, smokiness.',
      inputSchema: searchProductsSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(searchProducts)
  );

  // Get Product
  server.registerTool(
    'get_product',
    {
      title: 'Get Product by ID',
      description:
        'Retrieve detailed product info by Alko product ID. Optional: includeEnrichedData=true adds taste profile, usage tips, food pairings, certificates, ingredients, and whiskey smokiness from Alko API.',
      inputSchema: getProductSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(getProduct)
  );

  // Get Availability (physical stores + online webshop stock)
  server.registerTool(
    'get_availability',
    {
      title: 'Check Product Stock (Stores & Webshop)',
      description:
        'Check real-time product availability across Alko physical stores and Alko online webshop. Filter stores by city. Uses Alko live JSON APIs.',
      inputSchema: getAvailabilitySchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(getAvailability)
  );

  // List Stores
  server.registerTool(
    'list_stores',
    {
      title: 'List Alko Stores',
      description:
        'List ~360 Alko stores in Finland (and optionally ~97 pickup points via includePickupPoints=true). Filter by city name.',
      inputSchema: listStoresSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(listStores)
  );

  // Get Store Hours (today/tomorrow + weekly schedule + holiday exceptions)
  server.registerTool(
    'get_store_hours',
    {
      title: 'Get Store Opening Hours',
      description:
        'Get Alko store opening hours for today, tomorrow, a specific date (YYYY-MM-DD), or full 7-day weekly & holiday exception schedules (includeWeekly=true). Filter by store name, city, or openNow=true.',
      inputSchema: getStoreHoursSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(getStoreHours)
  );

  // Find Nearby Stores (geo-distance search)
  server.registerTool(
    'find_nearby_stores',
    {
      title: 'Find Nearby Alko Stores',
      description:
        'Find the closest Alko stores (and optionally pickup points) to given latitude/longitude coordinates, sorted by distance in km, with today/tomorrow hours and open-now status.',
      inputSchema: findNearbyStoresSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(findNearbyStores)
  );

  // Get Recommendations
  server.registerTool(
    'get_recommendations',
    {
      title: 'Get Wine/Drink Recommendations',
      description:
        'Get personalized product recommendations. Specify occasion, food pairing (uses Alko official food pairing API across 32 categories), price range, or preferences (organic, vegan).',
      inputSchema: getRecommendationsSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(getRecommendations)
  );

  // Get Vivino Rating
  server.registerTool(
    'get_vivino_rating',
    {
      title: 'Get Vivino Wine Rating',
      description:
        'Look up wine ratings from Vivino.com. Search by wine name/winery or provide direct Vivino HTTPS URL. Returns average rating (1-5 stars), rating count, and wine details. Results are cached.',
      inputSchema: getVivinoRatingSchema._def.schema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(getVivinoRating)
  );

  // Search Recipes (cocktails, mocktails, food recipes)
  server.registerTool(
    'search_recipes',
    {
      title: 'Search Alko Cocktail & Food Recipes',
      description:
        'Search Alko.fi official drink recipes (173 cocktails, mocktails, glögi, spritzes) and food recipes (865 dishes) with ingredients, prep times, and links. Supports fi, sv, and en locales.',
      inputSchema: searchRecipesSchema.shape,
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(searchRecipes)
  );

  // Sync Products (admin tool)
  server.registerTool(
    'sync_products',
    {
      title: 'Sync Product Database (Admin)',
      description:
        'Admin: Sync latest ~11,700 products from Alko JSON search API into Firestore while preserving enriched fields. Use get_sync_status to check freshness.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(async () => {
      const syncService = getDataSyncService();
      return syncService.syncProducts();
    })
  );

  // Sync Stores (admin tool)
  server.registerTool(
    'sync_stores',
    {
      title: 'Sync Store Database (Admin)',
      description:
        'Admin: Sync latest ~360 Alko stores, coordinates, weekly opening hours, and holiday exceptions from Alko /api/stores into Firestore.',
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    wrapToolHandler(async () => {
      const syncService = getDataSyncService();
      return syncService.syncStores();
    })
  );

  // Get Sync Status
  server.registerTool(
    'get_sync_status',
    {
      title: 'Get Database Status',
      description:
        'Check database health: product count, last sync timestamp, sync status. Use to verify data freshness before searches.',
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    wrapToolHandler(async () => {
      const syncService = getDataSyncService();
      return syncService.getSyncStatus();
    })
  );

  // ============== Register Resources & Prompts ==============
  registerResources(server);
  registerPrompts(server);

  return server;
}

/**
 * Start the server with STDIO transport
 */
async function startStdioServer(server: McpServer): Promise<void> {
  logger.info('Starting MCP server with STDIO transport');

  const transport = new StdioServerTransport();
  await server.connect(transport);

  logger.info('MCP server connected via STDIO');
}

/**
 * Validate API token from Authorization header
 * Returns true if valid, false if invalid
 * In local dev (no API_TOKEN set), always returns true
 */
function validateApiToken(req: import('http').IncomingMessage): boolean {
  if (!config.apiToken) {
    return true;
  }

  const authHeader = req.headers.authorization;
  if (!authHeader) {
    return false;
  }

  const token = authHeader.startsWith('Bearer ')
    ? authHeader.slice(7)
    : authHeader;

  const expected = Buffer.from(config.apiToken);
  const actual = Buffer.from(token);
  if (expected.length !== actual.length) {
    return false;
  }

  return timingSafeEqual(expected, actual);
}

/**
 * Start the server with HTTP transport (stateless: fresh McpServer per request)
 */
async function startHttpServer(): Promise<void> {
  logger.info(`Starting MCP server with HTTP transport on port ${config.port}`);
  logger.info(`API token authentication: ${config.apiToken ? 'enabled' : 'disabled (local dev)'}`);

  const httpServer = createServer(async (req, res) => {
    const pathname = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`).pathname;

    // Health check endpoint (no auth required)
    if (pathname === '/health' && req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'healthy' }));
      return;
    }

    // Validate API token for all other endpoints
    if (!validateApiToken(req)) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Unauthorized: Invalid or missing API token' }));
      return;
    }

    // MCP endpoint (create isolated server & transport per stateless request)
    if (pathname === '/mcp' || pathname === '/') {
      const requestServer = createMcpServer();
      const transport = new StreamableHTTPServerTransport({
        sessionIdGenerator: undefined,
      });

      res.on('close', () => {
        transport.close().catch(() => {});
        requestServer.close().catch(() => {});
      });

      try {
        await requestServer.connect(transport);
        await transport.handleRequest(req, res);
      } catch (error) {
        logger.error('Failed to handle MCP HTTP request', { error });
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Internal server error' }));
        }
      }
      return;
    }

    // 404 for other routes
    res.writeHead(404);
    res.end('Not Found');
  });

  httpServer.listen(config.port, () => {
    logger.info(`MCP server listening on http://localhost:${config.port}/mcp`);
  });
}

/**
 * Main entry point
 */
async function main(): Promise<void> {
  try {
    validateConfig();

    const useHttp = process.env.MCP_TRANSPORT === 'http' || process.env.PORT !== undefined;

    if (useHttp) {
      await startHttpServer();
    } else {
      const server = createMcpServer();
      await startStdioServer(server);
    }

    // Graceful shutdown
    const shutdown = async () => {
      logger.info('Shutting down...');
      const alkoScraper = getAlkoScraper();
      const vivinoScraper = getVivinoScraper();
      await Promise.all([alkoScraper.close(), vivinoScraper.close()]);
      process.exit(0);
    };

    process.on('SIGINT', shutdown);
    process.on('SIGTERM', shutdown);
  } catch (error) {
    logger.error('Failed to start server', { error });
    process.exit(1);
  }
}

main();
