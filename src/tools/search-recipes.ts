import { z } from 'zod';
import { getAlkoScraper } from '../services/scraper.js';
import { logger } from '../utils/logger.js';
import type { RecipeSearchResult } from '../types/index.js';

/**
 * Search recipes tool schema
 */
export const searchRecipesSchema = z.object({
  query: z
    .string()
    .optional()
    .describe('Search keywords (e.g., "negroni", "glögi", "spritz", "lohi", "joulupöytä")'),
  type: z
    .enum(['drink', 'food', 'article', 'all'])
    .optional()
    .default('all')
    .describe('Content type filter: "drink" (173 cocktails/mocktails), "food" (865 food recipes), "article", or "all"'),
  drinkType: z
    .string()
    .optional()
    .describe('Filter drink recipes by style (e.g., "Cocktail", "Mocktail", "Klassikko", "Glögi", "Spritz", "Booli", "Sangria")'),
  locale: z
    .enum(['fi', 'sv', 'en'])
    .optional()
    .default('fi')
    .describe('Language for recipes: "fi" (Finnish, richest catalog), "sv" (Swedish), or "en" (English)'),
  limit: z.number().min(1).max(30).default(10).describe('Maximum number of recipes to return'),
});

export type SearchRecipesInput = z.infer<typeof searchRecipesSchema>;

/**
 * Search Alko's official cocktail, mocktail, and food recipes
 */
export async function searchRecipes(input: SearchRecipesInput): Promise<RecipeSearchResult> {
  logger.info('Searching Alko recipes', { input });

  const scraper = getAlkoScraper();
  return scraper.searchRecipes({
    query: input.query,
    type: input.type,
    drinkType: input.drinkType,
    locale: input.locale,
    limit: input.limit,
  });
}
