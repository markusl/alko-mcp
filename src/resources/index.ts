import { McpServer, ResourceTemplate } from '@modelcontextprotocol/sdk/server/mcp.js';
import { FOOD_SYMBOLS } from '../types/food-symbols.js';
import { getProduct } from '../tools/get-product.js';
import { getStoreHours } from '../tools/get-store-hours.js';

/**
 * Valid Alko product types with English descriptions
 */
export const CATALOG_PRODUCT_TYPES = [
  { type: 'punaviinit', english: 'Red wines' },
  { type: 'valkoviinit', english: 'White wines' },
  { type: 'roseeviinit', english: 'Rosé wines' },
  { type: 'kuohuviinit ja samppanjat', english: 'Sparkling wines and champagnes' },
  { type: 'jälkiruokaviinit, väkevöidyt ja muut viinit', english: 'Dessert, fortified, and other wines' },
  { type: 'hanapakkaukset', english: 'Bag-in-box wines' },
  { type: 'viinijuomat', english: 'Wine-based drinks' },
  { type: 'oluet', english: 'Beers' },
  { type: 'siiderit', english: 'Ciders' },
  { type: 'juomasekoitukset', english: 'Ready-to-drink / mixed drinks' },
  { type: 'alkoholittomat', english: 'Non-alcoholic drinks' },
  { type: 'viskit', english: 'Whiskies' },
  { type: 'ginit ja maustetut viinat', english: 'Gins and flavored spirits' },
  { type: 'vodkat ja viinat', english: 'Vodkas and spirits' },
  { type: 'rommit', english: 'Rums' },
  { type: 'konjakit', english: 'Cognacs' },
  { type: 'brandyt, armanjakit ja calvadosit', english: 'Brandies, Armagnacs, and Calvados' },
  { type: 'liköörit ja katkerot', english: 'Liqueurs and bitters' },
  { type: 'lahja- ja juomatarvikkeet', english: 'Gift and drink accessories' },
];

export const CATALOG_BEER_TYPES = [
  'ipa',
  'lager',
  'ale',
  'stout & porter',
  'vehnäolut',
  'erikoisuus',
  'vahva lager',
  'pils',
  'tumma lager',
];

/**
 * Register MCP Resources and Resource Templates on the server
 */
export function registerResources(server: McpServer): void {
  // Static resource: valid product types
  server.registerResource(
    'catalog-types',
    'alko://catalog/types',
    {
      title: 'Alko Product Types',
      description: 'Valid Finnish Alko product type values (with English translations) for filtering search_products and get_recommendations.',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(CATALOG_PRODUCT_TYPES),
        },
      ],
    })
  );

  // Static resource: all 32 live food pairing symbols
  server.registerResource(
    'catalog-food-symbols',
    'alko://catalog/food-symbols',
    {
      title: 'Alko Food Pairing Symbols',
      description: 'All 32 official Alko.fi food pairing categories with Finnish names, API symbolIds, and English keywords.',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(FOOD_SYMBOLS),
        },
      ],
    })
  );

  // Static resource: valid beer types
  server.registerResource(
    'catalog-beer-types',
    'alko://catalog/beer-types',
    {
      title: 'Alko Beer Styles',
      description: 'Valid beerType filter values for Alko beer searches.',
      mimeType: 'application/json',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.href,
          mimeType: 'application/json',
          text: JSON.stringify(CATALOG_BEER_TYPES),
        },
      ],
    })
  );

  // Resource template: individual product by ID
  server.registerResource(
    'product-by-id',
    new ResourceTemplate('alko://products/{productId}', { list: undefined }),
    {
      title: 'Alko Product Details',
      description: 'Detailed Alko product record including enriched taste profile and food pairings.',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const productId = String(variables.productId || '');
      const product = await getProduct({ productId, includeEnrichedData: true });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(product ?? { error: `Product ${productId} not found` }),
          },
        ],
      };
    }
  );

  // Resource template: individual store + weekly hours by ID
  server.registerResource(
    'store-by-id',
    new ResourceTemplate('alko://stores/{storeId}', { list: undefined }),
    {
      title: 'Alko Store Details & Hours',
      description: 'Alko store location, opening hours, weekly schedule, and holiday exceptions.',
      mimeType: 'application/json',
    },
    async (uri, variables) => {
      const storeId = String(variables.storeId || '');
      const hours = await getStoreHours({ storeId, includeWeekly: true, limit: 1 });
      return {
        contents: [
          {
            uri: uri.href,
            mimeType: 'application/json',
            text: JSON.stringify(hours.stores[0] ?? { error: `Store ${storeId} not found` }),
          },
        ],
      };
    }
  );
}
