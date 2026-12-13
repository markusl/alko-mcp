import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

/**
 * Register guided MCP Prompts for common Alko shopping & sommelier workflows
 */
export function registerPrompts(server: McpServer): void {
  // 1. Sommelier dinner pairing workflow
  server.registerPrompt(
    'sommelier-pairing',
    {
      title: 'Sommelier Food & Drink Pairing',
      description: 'Find official Alko food-paired drinks for a dish or multi-course menu, verify store stock, and check Vivino ratings.',
      argsSchema: {
        dish: z.string().describe('Dish or menu to pair drinks with (e.g., "grilled salmon and asparagus", "poronkäristys")'),
        budgetEur: z.string().optional().describe('Target price range in EUR per bottle (e.g., "15-25")'),
        city: z.string().optional().describe('Finnish city or store name to check real-time stock (e.g., "Helsinki", "Kamppi")'),
        preferences: z.string().optional().describe('Dietary or taste preferences (e.g., "organic, vegan, dry white, non-alcoholic")'),
      },
    },
    ({ dish, budgetEur, city, preferences }) => {
      const parts = [
        `Act as a Finnish Alko sommelier and recommend the best drinks to pair with: "${dish}".`,
        budgetEur ? `Target budget per bottle: €${budgetEur}.` : null,
        city ? `Prioritize bottles currently in stock in ${city}.` : null,
        preferences ? `Preferences: ${preferences}.` : null,
        '',
        'Follow these steps using the Alko MCP tools:',
        '1. Call `get_recommendations` with the best matching `foodPairing` category (and price/organic/vegan filters if provided).',
        '2. If a specific store is known, use `search_products` with `storeId` or call `get_availability` (which includes webshop stock) on the top 3-5 candidates.',
        '3. Call `get_product` with `includeEnrichedData: true` for the top picks to confirm taste profile, usage tips, and certificates.',
        '4. For wine picks, optionally call `get_vivino_rating` to include community ratings.',
        '5. Present 3 tailored recommendations (e.g., Best Value, Sommelier Pick, Upgrade/Non-Alcoholic option) with prices, Alko product IDs, tasting notes, and stock status.',
      ].filter((line) => line !== null);

      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: parts.join('\n'),
            },
          },
        ],
      };
    }
  );

  // 2. Cocktail / mocktail shopping list workflow
  server.registerPrompt(
    'cocktail-shopping-list',
    {
      title: 'Cocktail & Mocktail Shopping List',
      description: 'Look up an official Alko cocktail or mocktail recipe, find exact Alko bottles for every alcoholic/specialty ingredient, and check local availability.',
      argsSchema: {
        drink: z.string().describe('Cocktail, mocktail, or style (e.g., "Negroni", "Hugo Spritz", "non-alcoholic glögi")'),
        guests: z.string().optional().describe('Number of guests or servings (e.g., "8")'),
        city: z.string().optional().describe('City to check store availability (e.g., "Tampere")'),
      },
    },
    ({ drink, guests, city }) => {
      const parts = [
        `Build a complete recipe and Alko shopping list for: "${drink}".`,
        guests ? `Scale quantities for ${guests} guests.` : null,
        city ? `Check real-time availability in ${city} stores.` : null,
        '',
        'Follow these steps using the Alko MCP tools:',
        '1. Call `search_recipes` with `type: "drink"` to find Alko\'s official recipe and ingredient list.',
        '2. For each spirit, wine, liqueur, or mixer available at Alko, call `search_products` to find suitable bottles (include good value and premium options).',
        city
          ? `3. Verify stock in ${city} using \`get_availability\` (or \`search_products\` with \`storeId\`) and check \`get_store_hours\` for open stores.`
          : '3. Verify webshop and store availability with `get_availability`.',
        '4. Output the scaled recipe, itemized Alko shopping list (product ID, name, bottle size, price), and estimated total cost.',
      ].filter((line) => line !== null);

      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: parts.join('\n'),
            },
          },
        ],
      };
    }
  );

  // 3. Party / event drink planner workflow
  server.registerPrompt(
    'party-planner',
    {
      title: 'Party & Event Drink Planner',
      description: 'Plan drink quantities, bottle selections (including non-alcoholic options), total budget, and store pickup for an event.',
      argsSchema: {
        occasion: z.string().describe('Type of event (e.g., "New Year celebration", "summer dinner party", "wedding toast")'),
        guests: z.string().describe('Total number of guests (e.g., "20")'),
        budgetEur: z.string().optional().describe('Total drink budget in EUR (e.g., "250")'),
        city: z.string().optional().describe('City for store stock and opening hours check'),
      },
    },
    ({ occasion, guests, budgetEur, city }) => {
      const parts = [
        `Plan a balanced Alko drink shopping list for a "${occasion}" with ${guests} guests.`,
        budgetEur ? `Total budget: €${budgetEur}.` : null,
        city ? `Target city for pickup: ${city}.` : null,
        '',
        'Follow these steps using the Alko MCP tools:',
        '1. Calculate sensible bottle quantities (welcome sparkling, main wines/beers, and at least 20% non-alcoholic options).',
        '2. Use `get_recommendations` and `search_products` (including `type: "alkoholittomat"`) to pick well-matched bottles within budget.',
        city
          ? `3. Use \`get_availability\` and \`get_store_hours\` (with \`includeWeekly: true\`) for ${city} to identify a single store that stocks the chosen bottles and confirm when it is open.`
          : '3. Check `get_availability` to confirm store and webshop stock for the selected bottles.',
        '4. Present a clear shopping table with quantities, product IDs, unit prices, subtotals, and pickup notes.',
      ].filter((line) => line !== null);

      return {
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: parts.join('\n'),
            },
          },
        ],
      };
    }
  );
}
